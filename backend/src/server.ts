import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { webhookRoutes } from './routes/webhook.js';
import { config, validateConfig } from './config.js';

export async function createApp() {
  const app = Fastify({
    trustProxy: false, // GHSA-444r-cwp2-x5xf: never trust X-Forwarded-* from clients
    bodyLimit: 65536,
    logger: {
      serializers: {
        req(request) {
          return {
            method: request.method,
            url: request.url,
            hostname: request.hostname,
            remoteAddress: request.ip,
          };
        },
      },
    },
  });

  // Register plugins
  await app.register(helmet, {
    // API-only service: block framing and MIME sniffing; keep a strict CSP.
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
    xFrameOptions: { action: 'deny' },
  });

  await app.register(rateLimit, {
    max: 100,
    timeWindow: '1 minute',
    keyGenerator: (request) => {
      const apiKey = request.headers['x-api-key'];
      return typeof apiKey === 'string' && apiKey ? apiKey : request.ip;
    },
    addHeaders: {
      'x-ratelimit-limit': true,
      'x-ratelimit-remaining': true,
      'x-ratelimit-reset': true,
      'retry-after': true,
    },
  });

  await app.register(cors, {
    origin: `chrome-extension://${config.extensionId}`,
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type', 'X-API-Key', 'X-Request-Signature'],
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.0.0',
      info: {
        title: 'LinkedIn Recruiter Automation API',
        description:
          'Backend webhook API used by the Chrome extension to submit recruiter messages, receive drafted replies, and relay Telegram approval callbacks.',
        version: '1.0.0',
      },
      servers: [
        {
          url: `http://${config.host}:${config.port}`,
          description: 'Local server',
        },
      ],
      tags: [
        { name: 'health', description: 'Service health and diagnostics' },
        {
          name: 'webhook',
          description: 'Extension ↔ backend message and reply webhooks',
        },
      ],
      components: {
        securitySchemes: {
          apiKey: {
            type: 'apiKey',
            in: 'header',
            name: 'X-API-Key',
            description:
              'Shared secret issued to the extension (EXTENSION_API_KEY).',
          },
          requestSignature: {
            type: 'apiKey',
            in: 'header',
            name: 'X-Request-Signature',
            description:
              'HMAC-SHA256 signature of the raw request body, formatted as `sha256=<hex>`.',
          },
          telegramSecret: {
            type: 'apiKey',
            in: 'header',
            name: 'X-Telegram-Bot-Api-Secret-Token',
            description:
              'Secret token configured on the Telegram webhook (TELEGRAM_WEBHOOK_SECRET).',
          },
        },
      },
    },
  });

  // Swagger UI is a documentation/introspection surface, so keep it out of production.
  if (process.env.NODE_ENV !== 'production') {
    await app.register(swaggerUi, {
      routePrefix: '/docs',
    });
  }

  // Register routes
  await app.register(webhookRoutes);

  // Health check — excluded from rate limiting
  app.get(
    '/health',
    {
      config: { rateLimit: false },
      schema: {
        tags: ['health'],
        summary: 'Health check',
        description:
          'Unauthenticated liveness probe. Always returns 200 when the server is up.',
        response: {
          200: {
            description: 'Server is healthy',
            type: 'object',
            properties: { status: { type: 'string', enum: ['ok'] } },
          },
        },
      },
    },
    async () => {
      return { status: 'ok' };
    },
  );

  // Memory diagnostics — dev/test only, never expose in production
  if (process.env.NODE_ENV !== 'production') {
    app.get(
      '/debug/memory',
      {
        config: { rateLimit: false },
        schema: {
          tags: ['health'],
          summary: 'Memory diagnostics (dev/test only)',
          description: 'Not registered when NODE_ENV=production.',
          response: {
            200: {
              type: 'object',
              properties: {
                rss: { type: 'number' },
                heapTotal: { type: 'number' },
                heapUsed: { type: 'number' },
                external: { type: 'number' },
              },
            },
          },
        },
      },
      async () => {
        const { rss, heapTotal, heapUsed, external } = process.memoryUsage();
        return { rss, heapTotal, heapUsed, external };
      },
    );
  }

  return app;
}

export function registerShutdownHandlers(
  app: FastifyInstance,
  timeoutMs = 10_000,
): void {
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info(`Received ${signal}, shutting down`);

    const timer = setTimeout(() => {
      app.log.error('Graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, timeoutMs);
    timer.unref();

    try {
      await app.close();
      clearTimeout(timer);
      process.exit(0);
    } catch (err) {
      app.log.error(err, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

/* v8 ignore start */
const start = async () => {
  try {
    validateConfig();
    const app = await createApp();
    await app.listen({
      port: config.port,
      host: config.host,
    });
    console.log(`Server running on http://${config.host}:${config.port}`);
    registerShutdownHandlers(app);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
};

if (process.env.NODE_ENV !== 'test') {
  void start();
}
/* v8 ignore end */

export { start };
