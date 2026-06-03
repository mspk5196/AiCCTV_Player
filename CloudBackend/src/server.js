import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import websocket from '@fastify/websocket';
import helmet from '@fastify/helmet';
import { pool } from './db/pool.js';
import { redis } from './db/redis.js';
import authRoutes from './routes/auth.js';
import deviceRoutes from './routes/devices.js';
import qrRoutes from './routes/qr.js';
import tunnelWs from './ws/tunnel.js';
import mobileWs from './ws/mobile.js';
import versionRoutes from './routes/version.js';

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';

const fastify = Fastify({
  logger: {
    transport: process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty' }
      : undefined,
  },
});

// Security headers — HSTS, XSS protection, etc.
await fastify.register(helmet, {
  hsts: process.env.NODE_ENV === 'production'
    ? { maxAge: 31536000, includeSubDomains: true, preload: true }
    : false,
  contentSecurityPolicy: false, // API server — no HTML to protect
});

// HTTPS redirect in production (Fastify runs behind Nginx/reverse proxy)
fastify.addHook('onRequest', async (request, reply) => {
  if (
    process.env.NODE_ENV === 'production' &&
    request.headers['x-forwarded-proto'] === 'http'
  ) {
    return reply.redirect(301, `https://${request.hostname}${request.url}`);
  }
});

// CORS — restrict in production via ALLOWED_ORIGINS env
const rawOrigins = process.env.ALLOWED_ORIGINS || '*';
await fastify.register(cors, {
  origin: rawOrigins === '*' ? true : rawOrigins.split(',').map((o) => o.trim()),
  credentials: true,
});

// JWT
await fastify.register(jwt, {
  secret: process.env.JWT_SECRET || (() => { throw new Error('JWT_SECRET env var required'); })(),
});

// WebSocket support
await fastify.register(websocket);

// Routes
await fastify.register(versionRoutes);
await fastify.register(authRoutes, { prefix: '/auth' });
await fastify.register(deviceRoutes);
await fastify.register(qrRoutes);

// WebSocket endpoints
await fastify.register(tunnelWs);
await fastify.register(mobileWs);

// Health check
fastify.get('/health', async () => ({
  status: 'ok',
  db: pool.totalCount >= 0 ? 'connected' : 'error',
  redis: redis.status,
}));

// Graceful shutdown
const shutdown = async (signal) => {
  fastify.log.info(`${signal} received — shutting down`);
  await fastify.close();
  await pool.end();
  redis.disconnect();
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

try {
  // Connect Redis — clear error if the container isn't running
  fastify.log.info(`Connecting to Redis at ${process.env.REDIS_URL || 'redis://localhost:6379'} ...`);
  await redis.connect();
  fastify.log.info('Redis connected');
} catch (err) {
  fastify.log.error(
    `Redis connection failed: ${err.message}\n` +
    `  Make sure databases are running:\n` +
    `  cd CloudBackend && docker compose -f docker-compose.dev.yml up`
  );
  process.exit(1);
}

try {
  await fastify.listen({ port: PORT, host: HOST });
} catch (err) {
  fastify.log.error(`Server failed to start: ${err.message}`);
  process.exit(1);
}
