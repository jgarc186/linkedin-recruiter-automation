import type { UserCriteria } from '../../shared/types';
import { DEFAULT_CRITERIA } from '../../shared/types';
import {
  loadStorageConfig,
  saveStorageConfig,
  DEFAULT_WEBHOOK_URL,
} from './storageConfig';

export type { UserCriteria };

export interface ExtensionSettings {
  webhookUrl: string;
  apiKey: string;
  criteria: UserCriteria;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  webhookUrl: DEFAULT_WEBHOOK_URL,
  apiKey: '',
  criteria: DEFAULT_CRITERIA,
};

export async function loadSettings(): Promise<ExtensionSettings> {
  try {
    const { webhookUrl, apiKey, criteria } = await loadStorageConfig();
    return {
      webhookUrl,
      apiKey,
      criteria: criteria || DEFAULT_SETTINGS.criteria,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  await saveStorageConfig(settings);
}

function parseCommaSeparated(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function validateWebhookUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'Invalid webhook URL. Must use http: or https:';
    }
    const isLocalhost = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(
      parsed.hostname,
    );
    if (parsed.protocol === 'http:' && !isLocalhost) {
      return 'Remote URLs require HTTPS to protect your API key from interception.';
    }
    return null;
  } catch {
    return 'Invalid webhook URL. Must use http: or https:';
  }
}

export async function initOptions(): Promise<void> {
  const settings = await loadSettings();

  const webhookUrlInput = document.getElementById(
    'webhook-url',
  ) as HTMLInputElement | null;
  const apiKeyInput = document.getElementById(
    'api-key',
  ) as HTMLInputElement | null;
  const minSeniorityInput = document.getElementById(
    'min-seniority',
  ) as HTMLInputElement | null;
  const preferredTechInput = document.getElementById(
    'preferred-tech',
  ) as HTMLInputElement | null;
  const avoidKeywordsInput = document.getElementById(
    'avoid-keywords',
  ) as HTMLInputElement | null;
  const locationsInput = document.getElementById(
    'locations',
  ) as HTMLInputElement | null;
  const minCompensationInput = document.getElementById(
    'min-compensation',
  ) as HTMLInputElement | null;
  const saveStatusEl = document.getElementById('save-status');

  if (
    !webhookUrlInput ||
    !apiKeyInput ||
    !minSeniorityInput ||
    !preferredTechInput ||
    !avoidKeywordsInput ||
    !locationsInput ||
    !minCompensationInput
  ) {
    console.error('Options form elements not found');
    return;
  }

  // Populate form
  webhookUrlInput.value = settings.webhookUrl;
  apiKeyInput.value = settings.apiKey;
  minSeniorityInput.value = settings.criteria.minSeniority;
  preferredTechInput.value = settings.criteria.preferredTechStack.join(', ');
  avoidKeywordsInput.value = settings.criteria.avoidKeywords.join(', ');
  locationsInput.value = settings.criteria.locations.join(', ');
  minCompensationInput.value = String(settings.criteria.minCompensation);
  if (saveStatusEl && !settings.apiKey) {
    saveStatusEl.textContent =
      'API key is session-only and clears when the browser closes. Re-enter it after restart.';
  }

  // Handle form submit
  const form = document.getElementById('options-form') as HTMLFormElement;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const webhookUrl = webhookUrlInput.value.trim();
    if (webhookUrl) {
      const urlError = validateWebhookUrl(webhookUrl);
      if (urlError) {
        if (saveStatusEl) saveStatusEl.textContent = urlError;
        return;
      }
    }

    const compensation = Number(minCompensationInput.value);
    if (isNaN(compensation) || compensation < 0) {
      if (saveStatusEl)
        saveStatusEl.textContent = 'Invalid compensation value.';
      return;
    }

    const newSettings: ExtensionSettings = {
      webhookUrl: webhookUrl || DEFAULT_SETTINGS.webhookUrl,
      apiKey: apiKeyInput.value,
      criteria: {
        minSeniority: minSeniorityInput.value,
        preferredTechStack: parseCommaSeparated(preferredTechInput.value),
        avoidKeywords: parseCommaSeparated(avoidKeywordsInput.value),
        locations: parseCommaSeparated(locationsInput.value),
        minCompensation: compensation,
      },
    };

    await saveSettings(newSettings);

    if (saveStatusEl) saveStatusEl.textContent = 'Settings saved!';
  });
}

/* v8 ignore next 3 */
if (!import.meta.env.VITEST) {
  void initOptions();
}
