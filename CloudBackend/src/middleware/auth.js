import { redis } from '../db/redis.js';

// Fastify preHandler — verifies JWT and checks the refresh token is not blacklisted.
export async function requireAuth(request, reply) {
  try {
    await request.jwtVerify();
    // Check if this specific token has been revoked (logout flow stores jti in Redis)
    const jti = request.user?.jti;
    if (jti) {
      const revoked = await redis.get(`revoked:${jti}`);
      if (revoked) return reply.code(401).send({ error: 'Token revoked' });
    }
  } catch {
    return reply.code(401).send({ error: 'Unauthorized' });
  }
}
