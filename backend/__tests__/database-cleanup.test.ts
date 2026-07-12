import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import { webhookRoutes } from '../src/routes/webhook.js';

const mockCleanupIntervalMs = vi.hoisted(() => 1000);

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
    databaseRetentionDays: 30,
    databaseCleanupIntervalMs: mockCleanupIntervalMs,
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

vi.mock('../src/db/database.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/db/database.js')>();
  return {
    ...actual,
    cleanupDatabase: vi.fn(actual.cleanupDatabase),
    getDatabaseStats: vi.fn(actual.getDatabaseStats),
  };
});

import { cleanupDatabase, getDatabaseStats } from '../src/db/database.js';

async function makeApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(webhookRoutes);
  return app;
}

describe('database cleanup scheduling', () => {
  let app: FastifyInstance;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(async () => {
    await app?.close();
    vi.useRealTimers();
  });

  it('runs cleanup once on startup', async () => {
    app = await makeApp();
    expect(cleanupDatabase).toHaveBeenCalledTimes(1);
    expect(vi.mocked(cleanupDatabase)).toHaveBeenCalledWith(
      expect.anything(),
      30,
    );
  });

  it('runs cleanup again after each configured interval elapses', async () => {
    app = await makeApp();
    expect(cleanupDatabase).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(mockCleanupIntervalMs);
    expect(cleanupDatabase).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(mockCleanupIntervalMs);
    expect(cleanupDatabase).toHaveBeenCalledTimes(3);
  });

  it('stops running cleanup after the app closes', async () => {
    app = await makeApp();
    await app.close();
    const callsAtClose = vi.mocked(cleanupDatabase).mock.calls.length;

    await vi.advanceTimersByTimeAsync(mockCleanupIntervalMs * 3);
    expect(cleanupDatabase).toHaveBeenCalledTimes(callsAtClose);
  });

  it('logs and continues when cleanup throws', async () => {
    vi.mocked(cleanupDatabase).mockImplementationOnce(() => {
      throw new Error('disk full');
    });

    app = await makeApp();
    expect(app).toBeDefined();
  });
});

describe('database cleanup scheduling defaults', () => {
  let app: FastifyInstance;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await app?.close();
  });

  it('falls back to a 30-day retention when config omits databaseRetentionDays', async () => {
    vi.doMock('../src/config.js', () => ({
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
    vi.resetModules();

    const { webhookRoutes: freshRoutes } =
      await import('../src/routes/webhook.js');
    const { cleanupDatabase: freshCleanupDatabase } =
      await import('../src/db/database.js');

    app = Fastify();
    await app.register(freshRoutes);

    expect(freshCleanupDatabase).toHaveBeenCalledWith(expect.anything(), 30);
  });
});

describe('GET /debug/database', () => {
  let app: FastifyInstance;
  let originalEnv: string | undefined;

  beforeEach(async () => {
    vi.clearAllMocks();
    originalEnv = process.env.NODE_ENV;
    app = await makeApp();
  });

  afterEach(async () => {
    process.env.NODE_ENV = originalEnv;
    await app.close();
  });

  it('returns database stats with a valid API key', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/debug/database',
      headers: { 'X-API-Key': 'test-api-key' },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(typeof body.messageCount).toBe('number');
    expect(typeof body.pendingReplyCount).toBe('number');
    expect(typeof body.deliveredReplyCount).toBe('number');
    expect(typeof body.pageCount).toBe('number');
    expect(typeof body.pageSize).toBe('number');
    expect(typeof body.sizeBytes).toBe('number');
  });

  it('returns 401 without an API key', async () => {
    const res = await app.inject({ method: 'GET', url: '/debug/database' });
    expect(res.statusCode).toBe(401);
  });

  it('returns 500 when getDatabaseStats throws', async () => {
    vi.mocked(getDatabaseStats).mockImplementationOnce(() => {
      throw new Error('pragma failed');
    });
    const res = await app.inject({
      method: 'GET',
      url: '/debug/database',
      headers: { 'X-API-Key': 'test-api-key' },
    });
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body)).toEqual({ error: 'Internal server error' });
  });
});

describe('GET /debug/database (production)', () => {
  let app: FastifyInstance;
  let originalEnv: string | undefined;

  beforeEach(async () => {
    vi.clearAllMocks();
    originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    app = await makeApp();
  });

  afterEach(async () => {
    process.env.NODE_ENV = originalEnv;
    await app.close();
  });

  it('is not registered in production', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/debug/database',
      headers: { 'X-API-Key': 'test-api-key' },
    });
    expect(res.statusCode).toBe(404);
  });
});
