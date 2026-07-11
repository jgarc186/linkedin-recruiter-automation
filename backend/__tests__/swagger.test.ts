import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../src/server.js';

vi.mock('../src/config.js', () => ({
  config: {
    port: 8000,
    host: '127.0.0.1',
    apiKey: 'test-api-key',
    extensionId: 'test-extension-id',
    databasePath: ':memory:',
    telegramBotToken: 'test-token',
    telegramUserId: '123456789',
    telegramWebhookSecret: 'test-webhook-secret',
    googleClientId: 'test-client-id',
    googleClientSecret: 'test-client-secret',
    googleRefreshToken: 'test-refresh-token',
  },
  validateConfig: vi.fn(),
}));

vi.mock('grammy', () => ({
  Api: vi.fn().mockImplementation(() => ({
    sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
    answerCallbackQuery: vi.fn().mockResolvedValue(true),
    editMessageReplyMarkup: vi.fn().mockResolvedValue(true),
  })),
}));

vi.mock('../src/services/telegram.js', () => ({
  sendApprovalRequest: vi.fn().mockResolvedValue(undefined),
  handleCallbackQuery: vi
    .fn()
    .mockResolvedValue({ message_id: 'msg_123', action: 'lets_talk' }),
}));

vi.mock('../src/services/calendar.js', () => ({
  generateTimeSlots: vi.fn().mockReturnValue([]),
  scheduleMeeting: vi.fn().mockResolvedValue({}),
}));

vi.mock('../src/db/database.js', () => ({
  initDatabase: vi.fn().mockReturnValue({
    prepare: vi
      .fn()
      .mockReturnValue({ run: vi.fn(), get: vi.fn(), all: vi.fn() }),
    transaction: vi
      .fn()
      .mockReturnValue({ exclusive: vi.fn().mockReturnValue([]) }),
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

describe('API docs (non-production)', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await createApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('serves the Swagger UI at /docs', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
  });

  it('exposes a valid OpenAPI 3 spec with all webhook and health endpoints documented', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    const spec = JSON.parse(res.body);

    expect(spec.openapi).toBe('3.0.0');
    expect(spec.info.title).toBe('LinkedIn Recruiter Automation API');

    const paths = Object.keys(spec.paths);
    expect(paths).toEqual(
      expect.arrayContaining([
        '/health',
        '/debug/memory',
        '/debug/database',
        '/webhook/message',
        '/webhook/reply',
        '/webhook/telegram/callback',
        '/webhook/pending-replies',
      ]),
    );

    expect(spec.paths['/webhook/message'].post.responses).toHaveProperty('200');
    expect(spec.paths['/webhook/message'].post.responses).toHaveProperty('401');
    expect(spec.paths['/webhook/message'].post.responses).toHaveProperty('500');
    expect(spec.paths['/webhook/pending-replies'].get.responses).toHaveProperty(
      '200',
    );

    expect(spec.components.securitySchemes).toHaveProperty('apiKey');
    expect(spec.components.securitySchemes).toHaveProperty('requestSignature');
    expect(spec.components.securitySchemes).toHaveProperty('telegramSecret');
  });
});

describe('API docs (production)', () => {
  let app: FastifyInstance;
  let originalEnv: string | undefined;

  beforeEach(async () => {
    originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    app = await createApp();
  });

  afterEach(async () => {
    process.env.NODE_ENV = originalEnv;
    await app.close();
  });

  it('does not expose the Swagger UI in production', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs' });
    expect(res.statusCode).toBe(404);
  });
});
