import bcrypt from 'bcrypt';
import { query } from '../db/pool.js';
import { redis } from '../db/redis.js';

const SALT_ROUNDS = 12;
const ACCESS_TTL = '15m';
const REFRESH_TTL_SEC = 60 * 60 * 24 * 30; // 30 days in seconds

export default async function authRoutes(fastify) {
  // POST /register
  fastify.post('/register', {
    schema: {
      body: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email' },
          password: { type: 'string', minLength: 8 },
        },
      },
    },
  }, async (request, reply) => {
    const { email, password } = request.body;
    const hash = await bcrypt.hash(password, SALT_ROUNDS);
    try {
      const { rows } = await query(
        'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, created_at',
        [email.toLowerCase().trim(), hash],
      );
      const user = rows[0];
      const tokens = await issueTokens(fastify, user.id, user.email);
      return reply.code(201).send({ user: { id: user.id, email: user.email }, ...tokens });
    } catch (err) {
      if (err.code === '23505') return reply.code(409).send({ error: 'Email already registered' });
      throw err;
    }
  });

  // POST /login
  fastify.post('/login', {
    schema: {
      body: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string' },
          password: { type: 'string' },
        },
      },
    },
  }, async (request, reply) => {
    const { email, password } = request.body;
    const { rows } = await query('SELECT * FROM users WHERE email = $1', [email.toLowerCase().trim()]);
    const user = rows[0];
    if (!user) return reply.code(401).send({ error: 'Invalid credentials' });
    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) return reply.code(401).send({ error: 'Invalid credentials' });
    const tokens = await issueTokens(fastify, user.id, user.email);
    return { user: { id: user.id, email: user.email }, ...tokens };
  });

  // POST /refresh
  fastify.post('/refresh', async (request, reply) => {
    const { refresh_token } = request.body || {};
    if (!refresh_token) return reply.code(400).send({ error: 'refresh_token required' });
    const stored = await redis.get(`refresh:${refresh_token}`);
    if (!stored) return reply.code(401).send({ error: 'Invalid or expired refresh token' });
    const { userId, email } = JSON.parse(stored);
    // Rotate: delete old, issue new
    await redis.del(`refresh:${refresh_token}`);
    const tokens = await issueTokens(fastify, userId, email);
    return tokens;
  });

  // POST /logout
  fastify.post('/logout', async (request, reply) => {
    const { refresh_token } = request.body || {};
    if (refresh_token) await redis.del(`refresh:${refresh_token}`);
    // Revoke the access token's jti if present
    try {
      const decoded = fastify.jwt.decode(request.headers.authorization?.replace('Bearer ', '') || '');
      if (decoded?.jti) {
        const remaining = decoded.exp - Math.floor(Date.now() / 1000);
        if (remaining > 0) await redis.setex(`revoked:${decoded.jti}`, remaining, '1');
      }
    } catch {}
    return { ok: true };
  });
}

async function issueTokens(fastify, userId, email) {
  const { nanoid } = await import('nanoid');
  const jti = nanoid();
  const access_token = fastify.jwt.sign(
    { sub: userId, email, jti },
    { expiresIn: ACCESS_TTL },
  );
  const refresh_token = nanoid(64);
  await redis.setex(
    `refresh:${refresh_token}`,
    REFRESH_TTL_SEC,
    JSON.stringify({ userId, email }),
  );
  return { access_token, refresh_token };
}
