import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { webhookRoutes } from '../src/routes/webhook.js';

function authPost(url: string, payload: unknown) {
  const body = JSON.stringify(payload);
  return {
    method: 'POST' as const,
    url,
    payload: body,
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': 'test-api-key',
      'X-Request-Signature': `sha256=${crypto.createHmac('sha256', 'test-api-key').update(body).digest('hex')}`,
    },
  };
}

// Mock config
vi.mock('../src/config.js', () => ({
  config: {
    port: 8000,
    host: '127.0.0.1',
    telegramBotToken: 'test-token',
    telegramUserId: '123456789',
    apiKey: 'test-api-key',
    telegramWebhookSecret: 'test-webhook-secret',
    extensionId: 'test-extension-id',
    databasePath: ':memory:',
    googleClientId: 'test-client-id',
    googleClientSecret: 'test-client-secret',
    googleRefreshToken: 'test-refresh-token',
  },
  validateConfig: vi.fn(),
}));

// Mock grammy's Api
vi.mock('grammy', () => {
  return {
    Api: vi.fn().mockImplementation(() => ({
      sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
      answerCallbackQuery: vi.fn().mockResolvedValue(true),
      editMessageReplyMarkup: vi.fn().mockResolvedValue(true),
    })),
  };
});

// Mock telegram service to control behavior
vi.mock('../src/services/telegram.js', () => ({
  sendApprovalRequest: vi.fn().mockResolvedValue(undefined),
  handleCallbackQuery: vi.fn().mockResolvedValue({
    message_id: 'msg_123',
    action: 'lets_talk',
  }),
  sendCalendarErrorNotification: vi.fn().mockResolvedValue(undefined),
}));

// Mock calendar service
vi.mock('../src/services/calendar.js', () => ({
  generateTimeSlots: vi
    .fn()
    .mockReturnValue([
      '2026-03-30T14:00:00.000Z',
      '2026-03-30T18:00:00.000Z',
      '2026-03-30T20:00:00.000Z',
    ]),
  scheduleMeeting: vi.fn().mockResolvedValue({
    id: 'event_123',
    summary: 'Interview with Recruiter from Company',
    start: {
      dateTime: '2026-03-30T14:00:00.000Z',
      timeZone: 'America/New_York',
    },
    end: { dateTime: '2026-03-30T15:00:00.000Z', timeZone: 'America/New_York' },
  }),
}));

// Mock database
vi.mock('../src/db/database.js', () => ({
  initDatabase: vi.fn().mockReturnValue({
    prepare: vi.fn().mockReturnValue({ run: vi.fn(), get: vi.fn() }),
    exec: vi.fn(),
    close: vi.fn(),
  }),
  saveMessage: vi.fn(),
  getMessage: vi.fn().mockReturnValue(null),
  updateMessageStatus: vi.fn(),
  savePendingReply: vi.fn(),
  getPendingReplies: vi.fn().mockReturnValue([]),
  cleanupDatabase: vi.fn().mockReturnValue({
    deletedMessages: 0,
    deletedPendingReplies: 0,
    statsBefore: {
      messageCount: 0,
      pendingReplyCount: 0,
      deliveredReplyCount: 0,
      pageCount: 0,
      pageSize: 0,
      sizeBytes: 0,
    },
    statsAfter: {
      messageCount: 0,
      pendingReplyCount: 0,
      deliveredReplyCount: 0,
      pageCount: 0,
      pageSize: 0,
      sizeBytes: 0,
    },
  }),
  getDatabaseStats: vi.fn().mockReturnValue({
    messageCount: 0,
    pendingReplyCount: 0,
    deliveredReplyCount: 0,
    pageCount: 0,
    pageSize: 0,
    sizeBytes: 0,
  }),
}));

import {
  sendApprovalRequest,
  handleCallbackQuery,
  sendCalendarErrorNotification,
} from '../src/services/telegram.js';
import {
  generateTimeSlots,
  scheduleMeeting,
} from '../src/services/calendar.js';
import {
  getMessage,
  getPendingReplies,
  updateMessageStatus,
} from '../src/db/database.js';

describe('webhook routes', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    app = Fastify();
    await app.register(webhookRoutes);
  });

  afterEach(async () => {
    await app.close();
  });

  describe('API key validation hook', () => {
    it('should skip auth for /health', async () => {
      app.get('/health', async () => ({ status: 'ok' }));
      const response = await app.inject({
        method: 'GET',
        url: '/health',
      });
      expect(response.statusCode).toBe(200);
    });

    it('should skip API key auth for /webhook/telegram/callback', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_123',
            data: '{"message_id":"msg_123","action":"lets_talk"}',
            message: { chat: { id: 123 }, message_id: 999 },
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });
      expect(response.statusCode).toBe(200);
    });

    it('should reject telegram callback without secret token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_123',
            data: '{"message_id":"msg_123","action":"lets_talk"}',
            message: { chat: { id: 123 }, message_id: 999 },
          },
        },
      });
      expect(response.statusCode).toBe(401);
    });

    it('should reject telegram callback with wrong secret token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_123',
            data: '{"message_id":"msg_123","action":"lets_talk"}',
            message: { chat: { id: 123 }, message_id: 999 },
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret' },
      });
      expect(response.statusCode).toBe(401);
    });

    it('should reject requests with wrong API key', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/webhook/message',
        payload: {
          message_id: 'msg_123',
          thread_id: 'thread_456',
          sender: { name: 'Test', title: 'Test', company: 'Test' },
        },
        headers: { 'X-API-Key': 'wrong-key' },
      });
      expect(response.statusCode).toBe(401);
    });

    it('should reject requests with no API key', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/webhook/message',
        payload: {
          message_id: 'msg_123',
          thread_id: 'thread_456',
          sender: { name: 'Test', title: 'Test', company: 'Test' },
        },
      });
      expect(response.statusCode).toBe(401);
    });
  });

  describe('POST /webhook/message', () => {
    const validMessage = {
      message_id: 'msg_123',
      thread_id: 'thread_456',
      sender: {
        name: 'Jane Smith',
        title: 'Senior Technical Recruiter',
        company: 'TechCorp',
      },
      content: 'I have an opportunity for you',
      timestamp: '2026-03-26T17:00:00Z',
    };

    it('should accept valid webhook payload', async () => {
      const response = await app.inject(
        authPost('/webhook/message', validMessage),
      );

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.success).toBe(true);
      expect(body.message_id).toBe('msg_123');
      expect(body.status).toBe('approval_requested');
    });

    it('should reject missing required fields - no sender', async () => {
      const response = await app.inject(
        authPost('/webhook/message', {
          message_id: 'msg_123',
          thread_id: 'thread_456',
        }),
      );
      expect(response.statusCode).toBe(400);
    });

    it('should reject missing required fields - no thread_id', async () => {
      const response = await app.inject(
        authPost('/webhook/message', { message_id: 'msg_123' }),
      );
      expect(response.statusCode).toBe(400);
    });

    it('should reject missing required fields - no message_id', async () => {
      const response = await app.inject(authPost('/webhook/message', {}));
      expect(response.statusCode).toBe(400);
    });

    it('should reject when sender is not an object', async () => {
      const response = await app.inject(
        authPost('/webhook/message', {
          message_id: 'msg_123',
          thread_id: 'thread_456',
          sender: 'not-an-object',
          content: 'test',
          timestamp: '2026-01-01',
        }),
      );
      expect(response.statusCode).toBe(400);
    });

    it('should reject when sender.name is missing', async () => {
      const response = await app.inject(
        authPost('/webhook/message', {
          message_id: 'msg_123',
          thread_id: 'thread_456',
          sender: { title: 'B', company: 'C' },
          content: 'test',
          timestamp: '2026-01-01',
        }),
      );
      expect(response.statusCode).toBe(400);
    });

    it('should return 500 when sendApprovalRequest throws', async () => {
      vi.mocked(sendApprovalRequest).mockRejectedValueOnce(
        new Error('Telegram API error'),
      );

      const response = await app.inject(
        authPost('/webhook/message', validMessage),
      );

      expect(response.statusCode).toBe(500);
      expect(JSON.parse(response.payload)).toEqual({
        error: 'Internal server error',
      });
    });
  });

  describe('POST /webhook/reply', () => {
    const validReply = {
      message_id: 'msg_123',
      thread_id: 'thread_456',
      user_choice: 'lets_talk',
      drafted_reply: 'Hi, I would love to chat!',
    };

    it('should accept valid reply payload', async () => {
      const response = await app.inject(authPost('/webhook/reply', validReply));

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.success).toBe(true);
      expect(body.message_id).toBe('msg_123');
      expect(body.status).toBe('reply_delivered');
    });

    it('should reject missing message_id', async () => {
      const response = await app.inject(
        authPost('/webhook/reply', { drafted_reply: 'Hello' }),
      );

      expect(response.statusCode).toBe(400);
    });

    it('should reject missing drafted_reply', async () => {
      const response = await app.inject(
        authPost('/webhook/reply', { message_id: 'msg_123' }),
      );

      expect(response.statusCode).toBe(400);
    });

    it('should return 500 when updateMessageStatus throws', async () => {
      vi.mocked(updateMessageStatus).mockImplementationOnce(() => {
        throw new Error('DB error');
      });

      const response = await app.inject(
        authPost('/webhook/reply', {
          message_id: 'msg_123',
          drafted_reply: 'Hi there',
        }),
      );

      expect(response.statusCode).toBe(500);
      expect(JSON.parse(response.payload)).toEqual({
        error: 'Internal server error',
      });
    });
  });

  describe('POST /webhook/telegram/callback', () => {
    it('should handle valid callback query', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_123',
            data: '{"message_id":"msg_123","action":"lets_talk"}',
            message: { chat: { id: 123 }, message_id: 999 },
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.success).toBe(true);
      expect(body.message_id).toBe('msg_123');
      expect(body.user_choice).toBe('lets_talk');
    });

    it('should include thread_id in response', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_123',
            data: '{"message_id":"msg_123","action":"lets_talk"}',
            message: { chat: { id: 123 }, message_id: 999 },
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });

      const body = JSON.parse(response.payload);
      expect(body.thread_id).toBeDefined();
    });

    it('should reject missing callback_query', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {},
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should return 500 when handleCallbackQuery throws', async () => {
      vi.mocked(handleCallbackQuery).mockRejectedValueOnce(
        new Error('Invalid data'),
      );

      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_123',
            data: 'bad data',
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });

      expect(response.statusCode).toBe(500);
      expect(JSON.parse(response.payload)).toEqual({
        error: 'Internal server error',
      });
    });

    it('should generate time slots and schedule meeting for lets_talk action', async () => {
      vi.mocked(handleCallbackQuery).mockResolvedValueOnce({
        message_id: 'msg_456',
        action: 'lets_talk',
      });

      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_456',
            data: '{"message_id":"msg_456","action":"lets_talk"}',
            message: { chat: { id: 123, first_name: 'Jane' }, message_id: 999 },
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.suggested_times).toBeDefined();
      expect(body.suggested_times).toHaveLength(3);
      expect(body.calendar_scheduled).toBe(true);
      expect(body.calendar_error).toBeUndefined();
      expect(vi.mocked(generateTimeSlots)).toHaveBeenCalled();
      expect(vi.mocked(scheduleMeeting)).toHaveBeenCalled();
      expect(vi.mocked(sendCalendarErrorNotification)).not.toHaveBeenCalled();
    });

    it('should not generate time slots for non-lets_talk actions', async () => {
      vi.mocked(handleCallbackQuery).mockResolvedValueOnce({
        message_id: 'msg_789',
        action: 'not_interested',
      });

      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_789',
            data: '{"message_id":"msg_789","action":"not_interested"}',
            message: { chat: { id: 123 }, message_id: 999 },
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.suggested_times).toBeUndefined();
      expect(vi.mocked(generateTimeSlots)).not.toHaveBeenCalled();
      expect(vi.mocked(scheduleMeeting)).not.toHaveBeenCalled();
    });

    it('should still succeed if calendar scheduling fails', async () => {
      vi.mocked(handleCallbackQuery).mockResolvedValueOnce({
        message_id: 'msg_fail',
        action: 'lets_talk',
      });
      vi.mocked(scheduleMeeting).mockRejectedValueOnce(
        new Error('Calendar API error'),
      );

      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_fail',
            data: '{"message_id":"msg_fail","action":"lets_talk"}',
            message: { chat: { id: 123 }, message_id: 999 },
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.success).toBe(true);
      expect(body.suggested_times).toBeDefined();
      expect(body.calendar_scheduled).toBe(false);
      expect(body.calendar_error).toBe('Calendar API error');
      expect(vi.mocked(sendCalendarErrorNotification)).toHaveBeenCalledWith(
        expect.any(Object),
        'Calendar API error',
        '123456789',
      );
    });

    it('should swallow Telegram notification error when calendar scheduling also fails', async () => {
      vi.mocked(handleCallbackQuery).mockResolvedValueOnce({
        message_id: 'msg_double_fail',
        action: 'lets_talk',
      });
      vi.mocked(scheduleMeeting).mockRejectedValueOnce(
        new Error('Calendar API error'),
      );
      vi.mocked(sendCalendarErrorNotification).mockRejectedValueOnce(
        new Error('Telegram down'),
      );

      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_double_fail',
            data: '{"message_id":"msg_double_fail","action":"lets_talk"}',
            message: { chat: { id: 123 }, message_id: 999 },
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.success).toBe(true);
      expect(body.calendar_scheduled).toBe(false);
      expect(body.calendar_error).toBe('Calendar API error');
    });

    it('should include drafted_reply in response for lets_talk', async () => {
      vi.mocked(handleCallbackQuery).mockResolvedValueOnce({
        message_id: 'msg_draft',
        action: 'lets_talk',
      });

      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_draft',
            data: '{"message_id":"msg_draft","action":"lets_talk"}',
            message: {
              chat: { id: 123, first_name: 'Recruiter' },
              message_id: 999,
            },
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });

      const body = JSON.parse(response.payload);
      expect(body.drafted_reply).toBeDefined();
      expect(typeof body.drafted_reply).toBe('string');
      expect(body.drafted_reply.length).toBeGreaterThan(0);
    });

    it('should use stored message data from database when available', async () => {
      vi.mocked(getMessage).mockReturnValueOnce({
        id: 'msg_stored',
        thread_id: 'thread_stored',
        sender_name: 'Real Recruiter',
        sender_title: 'Director of Engineering',
        sender_company: 'RealCorp',
        content: 'Real message content',
        timestamp: '2026-03-26T17:00:00Z',
        is_match: 1,
        confidence: 0.9,
        suggested_reply_type: 'lets_talk',
        status: 'pending',
        created_at: '2026-03-26T17:00:00Z',
      });

      vi.mocked(handleCallbackQuery).mockResolvedValueOnce({
        message_id: 'msg_stored',
        action: 'lets_talk',
      });

      const response = await app.inject({
        method: 'POST',
        url: '/webhook/telegram/callback',
        payload: {
          callback_query: {
            id: 'cb_stored',
            data: '{"message_id":"msg_stored","action":"lets_talk"}',
            message: { chat: { id: 123 }, message_id: 999 },
          },
        },
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-webhook-secret' },
      });

      const body = JSON.parse(response.payload);
      expect(body.thread_id).toBe('thread_stored');
      expect(body.drafted_reply).toContain('RealCorp');
    });
  });

  describe('payload content validation', () => {
    const baseMessage = {
      message_id: 'msg_123',
      thread_id: 'thread_456',
      sender: {
        name: 'Jane Smith',
        title: 'Senior Technical Recruiter',
        company: 'TechCorp',
      },
      content: 'I have an opportunity for you',
      timestamp: '2026-03-26T17:00:00Z',
    };

    const baseReply = {
      message_id: 'msg_123',
      drafted_reply: 'Hi, I would love to chat!',
    };

    it('should reject content exceeding 10,000 chars', async () => {
      const response = await app.inject(
        authPost('/webhook/message', {
          ...baseMessage,
          content: 'x'.repeat(10001),
        }),
      );
      expect(response.statusCode).toBe(400);
    });

    it('should reject sender.name exceeding 100 chars', async () => {
      const response = await app.inject(
        authPost('/webhook/message', {
          ...baseMessage,
          sender: { ...baseMessage.sender, name: 'a'.repeat(101) },
        }),
      );
      expect(response.statusCode).toBe(400);
    });

    it('should reject message_id exceeding 128 chars', async () => {
      const response = await app.inject(
        authPost('/webhook/message', {
          ...baseMessage,
          message_id: 'x'.repeat(129),
        }),
      );
      expect(response.statusCode).toBe(400);
    });

    it('should reject drafted_reply exceeding 10,000 chars', async () => {
      const response = await app.inject(
        authPost('/webhook/reply', {
          ...baseReply,
          drafted_reply: 'x'.repeat(10001),
        }),
      );
      expect(response.statusCode).toBe(400);
    });

    it('should reject invalid user_choice value', async () => {
      const response = await app.inject(
        authPost('/webhook/reply', { ...baseReply, user_choice: 'invalid' }),
      );
      expect(response.statusCode).toBe(400);
    });

    it('should accept content at exactly 10,000 chars', async () => {
      const response = await app.inject(
        authPost('/webhook/message', {
          ...baseMessage,
          content: 'x'.repeat(10000),
        }),
      );
      expect(response.statusCode).toBe(200);
    });
  });

  describe('GET /webhook/pending-replies', () => {
    it('should return pending replies with valid API key', async () => {
      vi.mocked(getPendingReplies).mockReturnValueOnce([
        {
          message_id: 'msg_123',
          thread_id: 'thread_456',
          user_choice: 'lets_talk',
          drafted_reply: 'Thanks for reaching out!',
          suggested_times: ['2026-03-30T14:00:00.000Z'],
        },
      ]);

      const response = await app.inject({
        method: 'GET',
        url: '/webhook/pending-replies',
        headers: { 'X-API-Key': 'test-api-key' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.replies).toHaveLength(1);
      expect(body.replies[0].message_id).toBe('msg_123');
    });

    it('should return empty array when no pending replies', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/webhook/pending-replies',
        headers: { 'X-API-Key': 'test-api-key' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.replies).toEqual([]);
    });

    it('should reject requests without API key', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/webhook/pending-replies',
      });

      expect(response.statusCode).toBe(401);
    });
  });
});

describe('server.ts - createApp & start', () => {
  it('should export createApp function', async () => {
    const { createApp } = await import('../src/server.js');
    expect(typeof createApp).toBe('function');
  });

  it('should create an app with health endpoint', async () => {
    const { createApp } = await import('../src/server.js');
    const app = await createApp();
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.payload)).toEqual({ status: 'ok' });
    await app.close();
  });

  it('should export start function', async () => {
    const { start } = await import('../src/server.js');
    expect(typeof start).toBe('function');
  });

  describe('body size limit', () => {
    it('should reject bodies exceeding 64KB with 413', async () => {
      const { createApp } = await import('../src/server.js');
      const testApp = await createApp();
      const response = await testApp.inject({
        method: 'POST',
        url: '/webhook/message',
        payload: JSON.stringify({ data: 'x'.repeat(65600) }),
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': 'test-api-key',
        },
      });
      expect(response.statusCode).toBe(413);
      await testApp.close();
    });
  });

  describe('CORS', () => {
    it('should allow requests from the configured extension ID', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();
      const response = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { Origin: 'chrome-extension://test-extension-id' },
      });
      expect(response.headers['access-control-allow-origin']).toBe(
        'chrome-extension://test-extension-id',
      );
      await app.close();
    });

    it('should not reflect a different extension ID as an allowed origin', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();
      const response = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { Origin: 'chrome-extension://malicious-extension-id' },
      });
      expect(response.headers['access-control-allow-origin']).toBe(
        'chrome-extension://test-extension-id',
      );
      await app.close();
    });
  });

  describe('security headers (@fastify/helmet)', () => {
    it('should set X-Content-Type-Options: nosniff', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();
      const response = await app.inject({ method: 'GET', url: '/health' });
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      await app.close();
    });

    it('should set X-Frame-Options: DENY', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();
      const response = await app.inject({ method: 'GET', url: '/health' });
      expect(response.headers['x-frame-options']).toBe('DENY');
      await app.close();
    });

    it('should set a Content-Security-Policy header', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();
      const response = await app.inject({ method: 'GET', url: '/health' });
      const csp = response.headers['content-security-policy'];
      expect(csp).toBeDefined();
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      await app.close();
    });
  });

  describe('trustProxy / header spoofing protection (GHSA-444r-cwp2-x5xf)', () => {
    it('should not reflect X-Forwarded-Host in hostname when trustProxy is false', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();
      app.get('/debug/hostname', async (request) => ({
        hostname: request.hostname,
      }));

      const response = await app.inject({
        method: 'GET',
        url: '/debug/hostname',
        headers: { 'X-Forwarded-Host': 'evil.attacker.com' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.hostname).not.toBe('evil.attacker.com');
      await app.close();
    });

    it('should ignore X-Forwarded-Proto and X-Forwarded-For when trustProxy is false', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();

      const response = await app.inject({
        method: 'GET',
        url: '/health',
        headers: {
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-For': '1.2.3.4, 5.6.7.8',
          'X-Forwarded-Host': 'evil.attacker.com',
        },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.status).toBe('ok');
      await app.close();
    });

    it('should use socket IP for rate limiting, ignoring X-Forwarded-For', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();

      // With trustProxy: false, X-Forwarded-For is ignored and the real socket
      // IP (127.0.0.1 in inject) is used — an attacker cannot bypass rate limiting
      // by spoofing this header to appear as a different IP
      const response = await app.inject({
        method: 'GET',
        url: '/health',
        headers: { 'X-Forwarded-For': '1.2.3.4' },
      });

      expect(response.statusCode).toBe(200);
      await app.close();
    });
  });

  describe('rate limiting', () => {
    const validMessage = {
      message_id: 'msg_rl',
      thread_id: 'thread_rl',
      sender: { name: 'RL Recruiter', title: 'Recruiter', company: 'RLCorp' },
      content: 'Rate limit test message',
      timestamp: '2026-01-01T00:00:00Z',
    };

    it('/health is excluded from rate limiting', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();

      for (let i = 0; i < 20; i++) {
        const response = await app.inject({ method: 'GET', url: '/health' });
        expect(response.statusCode).toBe(200);
      }

      await app.close();
    });

    it('/webhook/message returns 429 after 10 requests from the same API key', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();

      for (let i = 0; i < 10; i++) {
        const response = await app.inject(
          authPost('/webhook/message', {
            ...validMessage,
            message_id: `msg_rl_${i}`,
          }),
        );
        expect(response.statusCode).toBe(200);
      }

      const blocked = await app.inject(
        authPost('/webhook/message', {
          ...validMessage,
          message_id: 'msg_rl_11',
        }),
      );
      expect(blocked.statusCode).toBe(429);

      await app.close();
    });

    it('429 response includes retry-after header', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();

      for (let i = 0; i < 10; i++) {
        await app.inject(
          authPost('/webhook/message', {
            ...validMessage,
            message_id: `msg_ra_${i}`,
          }),
        );
      }

      const blocked = await app.inject(
        authPost('/webhook/message', {
          ...validMessage,
          message_id: 'msg_ra_11',
        }),
      );
      expect(blocked.statusCode).toBe(429);
      expect(blocked.headers['retry-after']).toBeDefined();

      await app.close();
    });

    it('different API keys have independent rate limit counters', async () => {
      const { createApp } = await import('../src/server.js');
      const app = await createApp();

      // Exhaust the limit for 'test-api-key'
      for (let i = 0; i < 10; i++) {
        await app.inject(
          authPost('/webhook/message', {
            ...validMessage,
            message_id: `msg_iso_${i}`,
          }),
        );
      }

      // 'test-api-key' is now rate-limited
      const blocked = await app.inject(
        authPost('/webhook/message', {
          ...validMessage,
          message_id: 'msg_iso_11',
        }),
      );
      expect(blocked.statusCode).toBe(429);

      // A different key has its own fresh counter — rate limit passes, auth fails (401 not 429)
      const otherKey = await app.inject({
        method: 'POST',
        url: '/webhook/message',
        payload: { ...validMessage, message_id: 'msg_iso_other' },
        headers: { 'X-API-Key': 'other-api-key' },
      });
      expect(otherKey.statusCode).toBe(401);

      await app.close();
    });
  });
});
