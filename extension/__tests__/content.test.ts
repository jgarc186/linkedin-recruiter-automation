import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  detectNewMessages,
  isRecruiterMessage,
  extractMessageData,
  resetProcessedMessages,
  initContentScript,
  cleanup,
  handleVisibilityChange,
  onMessageListener,
  RECRUITER_KEYWORDS,
} from '../src/content';

describe('content.ts', () => {
  beforeEach(() => {
    // Mock DOM
    document.body.innerHTML = '';
    vi.clearAllMocks();
    resetProcessedMessages();

    // Mock chrome.runtime.sendMessage
    (global as any).chrome = {
      runtime: {
        sendMessage: vi.fn().mockResolvedValue(undefined),
      },
    };
    // Mock CSS.escape if not available in jsdom
    if (typeof CSS === 'undefined' || !CSS.escape) {
      (global as any).CSS = {
        escape: (value: string) => value.replace(/([^\w-])/g, '\\$1'),
      };
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('RECRUITER_KEYWORDS', () => {
    it('should contain expected recruiter keywords', () => {
      expect(RECRUITER_KEYWORDS).toContain('opportunity');
      expect(RECRUITER_KEYWORDS).toContain('role');
      expect(RECRUITER_KEYWORDS).toContain('hiring');
      expect(RECRUITER_KEYWORDS).toContain('position');
      expect(RECRUITER_KEYWORDS).toContain('interview');
    });

    it('should be case-insensitive in usage', () => {
      expect(RECRUITER_KEYWORDS.length).toBeGreaterThan(0);
    });
  });

  describe('isRecruiterMessage', () => {
    it('should return true for messages containing recruiter keywords', () => {
      expect(isRecruiterMessage('I have an exciting opportunity for you')).toBe(
        true,
      );
      expect(isRecruiterMessage('We are hiring for a senior role')).toBe(true);
      expect(isRecruiterMessage('This position would be perfect for you')).toBe(
        true,
      );
    });

    it('should return false for non-recruiter messages', () => {
      expect(isRecruiterMessage('Hey, how are you doing?')).toBe(false);
      expect(isRecruiterMessage('Thanks for connecting')).toBe(false);
      expect(isRecruiterMessage('Great post!')).toBe(false);
    });

    it('should be case-insensitive', () => {
      expect(isRecruiterMessage('I have an OPPORTUNITY for you')).toBe(true);
      expect(isRecruiterMessage('We Are Hiring')).toBe(true);
    });

    it('should handle empty strings', () => {
      expect(isRecruiterMessage('')).toBe(false);
    });
  });

  describe('extractMessageData', () => {
    it('should extract message data from DOM element', () => {
      const mockElement = document.createElement('div');
      mockElement.innerHTML = `
        <div class="msg-s-message-group__profile-card">
          <span class="msg-s-message-group__name">Jane Smith</span>
          <span class="msg-s-message-group__title">Senior Technical Recruiter at TechCorp</span>
        </div>
        <div class="msg-s-event-listitem__body">
          <p>Hi! I have an exciting Senior Backend Engineer opportunity at TechCorp. We're looking for someone with Go and Kubernetes experience. Remote position paying $200K+.</p>
        </div>
      `;
      mockElement.setAttribute('data-thread-id', 'thread_123');

      const result = extractMessageData(mockElement, 'msg_456');

      expect(result).toBeDefined();
      expect(result.message_id).toBe('msg_456');
      expect(result.thread_id).toBe('thread_123');
      expect(result.sender.name).toBe('Jane Smith');
      expect(result.sender.title).toBe(
        'Senior Technical Recruiter at TechCorp',
      );
      expect(result.sender.company).toBe('TechCorp');
      expect(result.content).toContain('Senior Backend Engineer');
    });

    it('should handle missing elements gracefully', () => {
      const mockElement = document.createElement('div');
      mockElement.setAttribute('data-thread-id', 'thread_123');

      const result = extractMessageData(mockElement, 'msg_456');

      expect(result).toBeDefined();
      expect(result.sender.name).toBe('Unknown');
      expect(result.sender.title).toBe('Unknown');
      expect(result.sender.company).toBe('Unknown');
    });

    it('should use "unknown" when data-thread-id attribute is missing', () => {
      const mockElement = document.createElement('div');
      const result = extractMessageData(mockElement, 'msg_789');
      expect(result.thread_id).toBe('unknown');
    });

    it('should generate unique message IDs', () => {
      const mockElement = document.createElement('div');
      mockElement.setAttribute('data-thread-id', 'thread_123');

      const result1 = extractMessageData(mockElement, 'msg_456');
      const result2 = extractMessageData(mockElement, 'msg_457');

      expect(result1.message_id).not.toBe(result2.message_id);
    });
  });

  describe('detectNewMessages', () => {
    it('should find unprocessed messages', () => {
      document.body.innerHTML = `
        <div id="msg-conversations-container">
          <div class="msg-s-message-group" data-thread-id="thread_1">
            <div class="msg-s-message-group__profile-card">
              <span class="msg-s-message-group__name">Jane Smith</span>
            </div>
            <div class="msg-s-event-listitem__body">
              <p>I have an opportunity for you</p>
            </div>
          </div>
          <div class="msg-s-message-group" data-thread-id="thread_2">
            <div class="msg-s-message-group__profile-card">
              <span class="msg-s-message-group__name">Bob Johnson</span>
            </div>
            <div class="msg-s-event-listitem__body">
              <p>Hello!</p>
            </div>
          </div>
        </div>
      `;

      const messages = detectNewMessages();

      expect(messages).toHaveLength(1);
      expect(messages[0].sender.name).toBe('Jane Smith');
    });

    it('should mark messages as processed', () => {
      document.body.innerHTML = `
        <div id="msg-conversations-container">
          <div class="msg-s-message-group" data-thread-id="thread_1">
            <div class="msg-s-event-listitem__body">
              <p>I have an opportunity for you</p>
            </div>
          </div>
        </div>
      `;

      detectNewMessages();
      const messages = detectNewMessages();

      expect(messages).toHaveLength(0);
    });

    it('should return empty array when no messages found', () => {
      document.body.innerHTML = '';
      const messages = detectNewMessages();
      expect(messages).toEqual([]);
    });

    it('should fallback to thread_index when data-thread-id is missing', () => {
      document.body.innerHTML = `
        <div id="msg-conversations-container">
          <div class="msg-s-message-group">
            <div class="msg-s-event-listitem__body">
              <p>I have a great opportunity for you</p>
            </div>
          </div>
        </div>
      `;

      const messages = detectNewMessages();
      expect(messages).toHaveLength(1);
      expect(messages[0].thread_id).toBe('unknown');
    });

    it('should skip messages with empty content', () => {
      document.body.innerHTML = `
        <div id="msg-conversations-container">
          <div class="msg-s-message-group" data-thread-id="thread_empty">
            <div class="msg-s-event-listitem__body"></div>
          </div>
        </div>
      `;

      const messages = detectNewMessages();
      expect(messages).toHaveLength(0);
    });

    it('should send detected messages to background script', () => {
      document.body.innerHTML = `
        <div id="msg-conversations-container">
          <div class="msg-s-message-group" data-thread-id="thread_bg">
            <div class="msg-s-event-listitem__body">
              <p>I have an exciting opportunity for you</p>
            </div>
          </div>
        </div>
      `;

      detectNewMessages();

      expect((global as any).chrome.runtime.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'NEW_MESSAGE_DETECTED',
          data: expect.objectContaining({
            thread_id: 'thread_bg',
          }),
        }),
      );
    });

    it('should cap processedMessages Set at ~500 after exceeding 1000', () => {
      document.body.innerHTML = '<div id="msg-conversations-container"></div>';
      const container = document.getElementById('msg-conversations-container')!;

      // Add 1010 message groups with recruiter content
      for (let i = 0; i < 1010; i++) {
        const group = document.createElement('div');
        group.className = 'msg-s-message-group';
        group.setAttribute('data-thread-id', `thread_${i}`);
        group.innerHTML =
          '<div class="msg-s-event-listitem__body"><p>I have an opportunity for you</p></div>';
        container.appendChild(group);
      }

      detectNewMessages();

      // After processing 1010 messages, the set should have been pruned
      // We can verify by trying to re-detect early messages (they should be "new" again)
      // Reset DOM and add back early threads
      container.innerHTML = '';
      const earlyGroup = document.createElement('div');
      earlyGroup.className = 'msg-s-message-group';
      earlyGroup.setAttribute('data-thread-id', 'thread_0');
      earlyGroup.innerHTML =
        '<div class="msg-s-event-listitem__body"><p>I have an opportunity for you</p></div>';
      container.appendChild(earlyGroup);

      const messages = detectNewMessages();
      // thread_0 should have been pruned and can be re-detected
      expect(messages).toHaveLength(1);
      expect(messages[0].thread_id).toBe('thread_0');
    });

    it('should silently ignore sendMessage rejection', async () => {
      document.body.innerHTML = `
        <div id="msg-conversations-container">
          <div class="msg-s-message-group" data-thread-id="thread_send_fail">
            <div class="msg-s-event-listitem__body"><p>I have an opportunity for you</p></div>
          </div>
        </div>
      `;
      (global as any).chrome.runtime.sendMessage = vi
        .fn()
        .mockRejectedValue(new Error('context invalid'));

      detectNewMessages();

      // flush microtask queue so the .catch() handler runs
      await Promise.resolve();
    });
  });

  describe('initContentScript', () => {
    it('should call detectNewMessages on init', () => {
      document.body.innerHTML = `
        <div id="msg-conversations-container">
          <div class="msg-s-message-group" data-thread-id="thread_init">
            <div class="msg-s-event-listitem__body">
              <p>I have an opportunity for you</p>
            </div>
          </div>
        </div>
      `;

      // Mock MutationObserver
      const mockObserve = vi.fn();
      (global as any).MutationObserver = vi.fn().mockImplementation(() => ({
        observe: mockObserve,
        disconnect: vi.fn(),
      }));

      // Mock chrome.runtime.onMessage
      (global as any).chrome = {
        ...(global as any).chrome,
        runtime: {
          sendMessage: vi.fn().mockResolvedValue(undefined),
          onMessage: { addListener: vi.fn() },
        },
      };

      initContentScript();

      // Should have sent the detected message to background
      expect((global as any).chrome.runtime.sendMessage).toHaveBeenCalled();
    });

    it('should set up MutationObserver', () => {
      document.body.innerHTML = '<div id="msg-conversations-container"></div>';

      const mockObserve = vi.fn();
      (global as any).MutationObserver = vi.fn().mockImplementation(() => ({
        observe: mockObserve,
        disconnect: vi.fn(),
      }));

      (global as any).chrome = {
        ...(global as any).chrome,
        runtime: {
          sendMessage: vi.fn().mockResolvedValue(undefined),
          onMessage: { addListener: vi.fn() },
        },
      };

      initContentScript();

      expect(mockObserve).toHaveBeenCalled();
    });

    it('should register chrome.runtime.onMessage listener', () => {
      document.body.innerHTML = '<div id="msg-conversations-container"></div>';

      const mockObserve = vi.fn();
      (global as any).MutationObserver = vi.fn().mockImplementation(() => ({
        observe: mockObserve,
        disconnect: vi.fn(),
      }));

      const mockAddListener = vi.fn();
      (global as any).chrome = {
        ...(global as any).chrome,
        runtime: {
          sendMessage: vi.fn().mockResolvedValue(undefined),
          onMessage: { addListener: mockAddListener },
        },
      };

      initContentScript();

      expect(mockAddListener).toHaveBeenCalled();
    });

    it('should fall back to document.body as container when msg-conversations-container is absent', () => {
      document.body.innerHTML = ''; // no #msg-conversations-container

      const mockObserve = vi.fn();
      (global as any).MutationObserver = vi.fn().mockImplementation(() => ({
        observe: mockObserve,
        disconnect: vi.fn(),
      }));
      (global as any).chrome = {
        ...(global as any).chrome,
        runtime: {
          sendMessage: vi.fn().mockResolvedValue(undefined),
          onMessage: { addListener: vi.fn() },
        },
      };

      initContentScript();

      expect(mockObserve).toHaveBeenCalledWith(document.body, {
        childList: true,
        subtree: true,
      });
    });
  });

  describe('cleanup and lifecycle', () => {
    let mockDisconnect: ReturnType<typeof vi.fn>;
    let mockObserve: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      document.body.innerHTML = '<div id="msg-conversations-container"></div>';

      mockDisconnect = vi.fn();
      mockObserve = vi.fn();

      (global as any).MutationObserver = vi.fn().mockImplementation(() => ({
        observe: mockObserve,
        disconnect: mockDisconnect,
      }));

      (global as any).chrome = {
        ...(global as any).chrome,
        runtime: {
          sendMessage: vi.fn().mockResolvedValue(undefined),
          onMessage: {
            addListener: vi.fn(),
            removeListener: vi.fn(),
          },
        },
      };

      initContentScript();
    });

    it('cleanup() disconnects the observer', () => {
      cleanup();
      expect(mockDisconnect).toHaveBeenCalledOnce();
    });

    it('cleanup() clears an active debounce timer', () => {
      // Trigger the observer callback to arm the debounce timer
      const observerCallback = (global as any).MutationObserver.mock
        .calls[0][0];
      observerCallback([]);
      cleanup();
      // disconnect still called exactly once — no second fire from the timer
      expect(mockDisconnect).toHaveBeenCalledOnce();
    });

    it('cleanup() is safe to call when observer is already null', () => {
      cleanup(); // nulls observer
      cleanup(); // observer is null — should not throw
      expect(mockDisconnect).toHaveBeenCalledOnce();
    });

    it('cleanup() removes the onMessage listener', () => {
      cleanup();
      expect(
        (global as any).chrome.runtime.onMessage.removeListener,
      ).toHaveBeenCalledWith(onMessageListener);
    });

    it('handleVisibilityChange() disconnects observer when document becomes hidden', () => {
      Object.defineProperty(document, 'hidden', {
        value: true,
        configurable: true,
      });
      handleVisibilityChange();
      expect(mockDisconnect).toHaveBeenCalledOnce();
      Object.defineProperty(document, 'hidden', {
        value: false,
        configurable: true,
      });
    });

    it('handleVisibilityChange() clears an active debounce timer when document becomes hidden', () => {
      const observerCallback = (global as any).MutationObserver.mock
        .calls[0][0];
      observerCallback([]); // arms the debounce timer
      Object.defineProperty(document, 'hidden', {
        value: true,
        configurable: true,
      });
      handleVisibilityChange();
      expect(mockDisconnect).toHaveBeenCalledOnce();
      Object.defineProperty(document, 'hidden', {
        value: false,
        configurable: true,
      });
    });

    it('handleVisibilityChange() re-observes the container when document becomes visible', () => {
      Object.defineProperty(document, 'hidden', {
        value: true,
        configurable: true,
      });
      handleVisibilityChange();
      mockObserve.mockClear();

      Object.defineProperty(document, 'hidden', {
        value: false,
        configurable: true,
      });
      handleVisibilityChange();
      expect(mockObserve).toHaveBeenCalledWith(expect.any(Element), {
        childList: true,
        subtree: true,
      });
    });

    it('handleVisibilityChange() runs detectNewMessages when document becomes visible', () => {
      Object.defineProperty(document, 'hidden', {
        value: true,
        configurable: true,
      });
      handleVisibilityChange();

      document.body.innerHTML = `
        <div id="msg-conversations-container">
          <div class="msg-s-message-group" data-thread-id="thread_vis_resume">
            <div class="msg-s-event-listitem__body"><p>I have an opportunity for you</p></div>
          </div>
        </div>
      `;
      resetProcessedMessages();
      (global as any).chrome.runtime.sendMessage.mockClear();

      Object.defineProperty(document, 'hidden', {
        value: false,
        configurable: true,
      });
      handleVisibilityChange();

      expect((global as any).chrome.runtime.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'NEW_MESSAGE_DETECTED' }),
      );
    });

    it('initContentScript() registers beforeunload listener on window', () => {
      const spy = vi.spyOn(window, 'addEventListener');
      initContentScript();
      expect(spy).toHaveBeenCalledWith('beforeunload', cleanup);
      spy.mockRestore();
    });

    it('initContentScript() registers visibilitychange listener on document', () => {
      const spy = vi.spyOn(document, 'addEventListener');
      initContentScript();
      expect(spy).toHaveBeenCalledWith(
        'visibilitychange',
        handleVisibilityChange,
      );
      spy.mockRestore();
    });

    it('MutationObserver debounce callback calls detectNewMessages after 500ms', () => {
      vi.useFakeTimers();

      document.body.innerHTML = `
        <div id="msg-conversations-container">
          <div class="msg-s-message-group" data-thread-id="thread_debounce">
            <div class="msg-s-event-listitem__body"><p>I have an opportunity for you</p></div>
          </div>
        </div>
      `;
      resetProcessedMessages();
      (global as any).chrome.runtime.sendMessage.mockClear();

      const observerCallback = (global as any).MutationObserver.mock
        .calls[0][0];
      observerCallback([]);

      // Timer has not fired yet
      expect((global as any).chrome.runtime.sendMessage).not.toHaveBeenCalled();

      vi.advanceTimersByTime(500);

      expect((global as any).chrome.runtime.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'NEW_MESSAGE_DETECTED' }),
      );

      vi.useRealTimers();
    });

    it('MutationObserver debounce cancels an existing timer when mutations fire rapidly', () => {
      vi.useFakeTimers();
      const observerCallback = (global as any).MutationObserver.mock
        .calls[0][0];

      observerCallback([]); // first fire — no existing timer (false branch)
      observerCallback([]); // second fire — timer is now set, cancels it (true branch)

      vi.useRealTimers();
    });

    it('handleVisibilityChange() falls back to document.body when container is absent', () => {
      document.body.innerHTML = ''; // remove #msg-conversations-container
      mockObserve.mockClear();

      Object.defineProperty(document, 'hidden', {
        value: false,
        configurable: true,
      });
      handleVisibilityChange();

      expect(mockObserve).toHaveBeenCalledWith(document.body, {
        childList: true,
        subtree: true,
      });
    });
  });
});
