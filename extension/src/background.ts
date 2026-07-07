import type {
  MessageData,
  WebhookReplyPayload,
  UserCriteria,
} from '../../shared/types';
import { loadStorageConfig, DEFAULT_WEBHOOK_URL } from './storageConfig';

export async function computeHmacSha256(
  secret: string,
  data: string,
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const buf = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const PENDING_SENDS_KEY = 'pending_sends';
const PENDING_SEND_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_RETRY_ATTEMPTS = 5;
const BASE_RETRY_DELAY_MS = 60 * 1000;
const MISSING_API_KEY_BADGE_TEXT = 'KEY!';

interface PendingSend {
  id: string;
  data: MessageData;
  enqueuedAt: number;
  attempts: number;
  nextRetryAt: number;
}

let hasWarnedMissingApiKey = false;

function markMissingApiKey(): void {
  if (!hasWarnedMissingApiKey) {
    console.warn(
      'API key is missing. Open extension options and set it for this browser session.',
    );
    hasWarnedMissingApiKey = true;
  }

  if (chrome.action) {
    void chrome.action.setBadgeText({ text: MISSING_API_KEY_BADGE_TEXT });
    void chrome.action.setBadgeBackgroundColor({ color: '#B91C1C' });
    void chrome.action.setTitle({
      title:
        'LinkedIn Recruiter Plugin: API key missing. Open options to set it.',
    });
  }
}

function clearMissingApiKeyState(): void {
  hasWarnedMissingApiKey = false;
  if (chrome.action) {
    void chrome.action.setBadgeText({ text: '' });
    void chrome.action.setTitle({ title: 'LinkedIn Recruiter Plugin' });
  }
}

export async function getConfig(): Promise<{
  webhookUrl: string;
  apiKey: string;
  criteria?: UserCriteria;
}> {
  try {
    return await loadStorageConfig();
  } catch {
    return {
      webhookUrl: DEFAULT_WEBHOOK_URL,
      apiKey: '',
    };
  }
}

// Storage helpers for pending sends queue
async function loadPendingSends(): Promise<PendingSend[]> {
  try {
    const data = await chrome.storage.local.get(PENDING_SENDS_KEY);
    return data[PENDING_SENDS_KEY] || [];
  } catch {
    return [];
  }
}

async function enqueuePendingSend(data: MessageData): Promise<string> {
  const pending = await loadPendingSends();
  const id = `${Date.now()}_${Math.random()}`;
  pending.push({
    id,
    data,
    enqueuedAt: Date.now(),
    attempts: 0,
    nextRetryAt: 0,
  });
  await chrome.storage.local.set({ [PENDING_SENDS_KEY]: pending });
  return id;
}

async function removePendingSend(id: string): Promise<void> {
  const pending = await loadPendingSends();
  const filtered = pending.filter((entry) => entry.id !== id);
  await chrome.storage.local.set({ [PENDING_SENDS_KEY]: filtered });
}

export async function handleWebhookSend(data: MessageData): Promise<void> {
  const id = await enqueuePendingSend(data);
  try {
    const { webhookUrl, apiKey, criteria } = await getConfig();
    if (!apiKey.trim()) {
      markMissingApiKey();
      return;
    }
    clearMissingApiKeyState();

    const payload = criteria ? { ...data, criteria } : data;
    const body = JSON.stringify(payload);
    const sig = await computeHmacSha256(apiKey, body);
    const response = await fetch(`${webhookUrl}/webhook/message`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
        'X-Request-Signature': `sha256=${sig}`,
      },
      body,
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    await removePendingSend(id);
  } catch (error) {
    // Left in pending_sends — will be retried by processPendingSends on next wake
    console.error('Failed to send webhook, queued for retry:', error);
  }
}

export async function processPendingSends(): Promise<void> {
  const pending = await loadPendingSends();
  const now = Date.now();
  const nonStalePending = pending.filter(
    (entry) => now - entry.enqueuedAt <= PENDING_SEND_TTL_MS,
  );

  const { webhookUrl, apiKey, criteria } = await getConfig();
  if (!apiKey.trim()) {
    markMissingApiKey();
    await chrome.storage.local.set({ [PENDING_SENDS_KEY]: nonStalePending });
    return;
  }
  clearMissingApiKeyState();

  const stillPending: PendingSend[] = [];

  for (const entry of nonStalePending) {
    if (entry.attempts >= MAX_RETRY_ATTEMPTS) {
      console.error(
        `Dropping message ${entry.data.message_id} after ${MAX_RETRY_ATTEMPTS} failed attempts`,
      );
      continue;
    }

    if (now < (entry.nextRetryAt ?? 0)) {
      stillPending.push(entry);
      continue;
    }

    try {
      const payload = criteria ? { ...entry.data, criteria } : entry.data;
      const body = JSON.stringify(payload);
      const sig = await computeHmacSha256(apiKey, body);
      const response = await fetch(`${webhookUrl}/webhook/message`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': apiKey,
          'X-Request-Signature': `sha256=${sig}`,
        },
        body,
      });

      if (!response.ok)
        throw new Error(`HTTP error! status: ${response.status}`);
      // success — don't add to stillPending
    } catch {
      const newAttempts = entry.attempts + 1;
      const backoffMs = Math.pow(2, entry.attempts) * BASE_RETRY_DELAY_MS;
      stillPending.push({
        ...entry,
        attempts: newAttempts,
        nextRetryAt: now + backoffMs,
      });
    }
  }

  await chrome.storage.local.set({ [PENDING_SENDS_KEY]: stillPending });
}

export async function handleWebhookResponse(
  response: WebhookReplyPayload,
): Promise<void> {
  try {
    // Store the drafted reply
    await chrome.storage.local.set({
      [`reply_${response.thread_id}`]: {
        messageId: response.message_id,
        draftedReply: response.drafted_reply,
        suggestedTimes: response.suggested_times,
        timestamp: Date.now(),
      },
    });

    // Notify content script
    const tabs = await chrome.tabs.query({
      url: 'https://www.linkedin.com/messaging/*',
    });

    for (const tab of tabs) {
      if (tab.id) {
        try {
          await chrome.tabs.sendMessage(tab.id, {
            type: 'NEW_REPLY_AVAILABLE',
            threadId: response.thread_id,
            messageId: response.message_id,
            draftedReply: response.drafted_reply,
          });
        } catch {
          // Tab might not have content script loaded, ignore
        }
      }
    }
  } catch (error) {
    console.error('Error handling webhook response:', error);
  }
}

export async function pollPendingReplies(): Promise<void> {
  try {
    const { webhookUrl, apiKey } = await getConfig();
    if (!apiKey.trim()) {
      markMissingApiKey();
      return;
    }
    clearMissingApiKeyState();

    const response = await fetch(`${webhookUrl}/webhook/pending-replies`, {
      headers: {
        'X-API-Key': apiKey,
      },
    });

    if (!response.ok) return;

    const data = await response.json();
    const replies: WebhookReplyPayload[] = data.replies || [];

    for (const reply of replies) {
      await handleWebhookResponse(reply);
    }
  } catch (error) {
    console.error('Error polling pending replies:', error);
  }
}

// Named listener functions for reliable MV3 registration
function onAlarmHandler(alarm: chrome.alarms.Alarm): void {
  if (alarm.name === 'keepAlive') {
    void processPendingSends();
  }
  if (alarm.name === 'pollReplies') {
    void pollPendingReplies();
  }
}

function onMessageHandler(
  message: any,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: any) => void,
): boolean {
  if (message.type === 'NEW_MESSAGE_DETECTED') {
    handleWebhookSend(message.data)
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true; // Keep channel open for async
  }

  return false;
}

export function maintainConnection(): void {
  // Use chrome.alarms for reliable MV3 keep-alive and polling
  if (chrome.alarms) {
    void chrome.alarms.create('keepAlive', { periodInMinutes: 1 });
    void chrome.alarms.create('pollReplies', { periodInMinutes: 0.5 });
  }
}

// Export listeners for testing
export { onAlarmHandler as __testOnAlarmHandler };
export { onMessageHandler as __testOnMessageHandler };

// Module-level listener registration (runs synchronously on every SW wake)
/* v8 ignore next 5 */
if (typeof chrome !== 'undefined' && chrome.alarms) {
  chrome.alarms.onAlarm.addListener(onAlarmHandler);
  chrome.runtime.onMessage.addListener(onMessageHandler);
  maintainConnection();
}
