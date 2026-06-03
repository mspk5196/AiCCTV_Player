import bcrypt from 'bcrypt';
import { query } from '../db/pool.js';
import { redis } from '../db/redis.js';
import { requireAuth } from '../middleware/auth.js';

const QR_TTL_SEC = 5 * 60; // 5 minutes

export default async function qrRoutes(fastify) {
  // POST /qr/generate — mobile app calls this to get a pairing QR
  // Returns a short-lived token the connector will scan and consume.
  fastify.post('/qr/generate', { preHandler: requireAuth }, async (request) => {
    const { nanoid } = await import('nanoid');
    const token = nanoid(32);
    // Store with no deviceId yet — connector will register itself on consume
    await redis.setex(`qr:pending:${token}`, QR_TTL_SEC, '1');
    const cloudUrl = process.env.CLOUD_URL || `http://localhost:${process.env.PORT || 3000}`;
    return {
      token,
      cloud_url: cloudUrl,
      expires_in: QR_TTL_SEC,
      // QR payload the connector binary will read when run with --pair
      qr_payload: JSON.stringify({ token, cloud_url: cloudUrl }),
    };
  });

  // POST /qr/consume — Go connector calls this during --pair setup
  // Creates the device record and returns device_id + device_secret.
  fastify.post('/qr/consume', async (request, reply) => {
    const { token, channels, dvr_model, connector_version } = request.body || {};
    if (!token) return reply.code(400).send({ error: 'token required' });

    const pending = await redis.get(`qr:pending:${token}`);
    if (!pending) return reply.code(404).send({ error: 'Token not found or expired' });

    const { nanoid } = await import('nanoid');
    const deviceSecret = nanoid(48);
    const secretHash = await bcrypt.hash(deviceSecret, 10);

    // Create device with no owner yet; owner is assigned when mobile calls /devices/pair
    const { rows } = await query(
      `INSERT INTO devices (owner_user_id, name, device_secret_hash, channels_json, dvr_model, connector_version, last_seen)
       VALUES (NULL, 'My DVR', $1, $2, $3, $4, NOW())
       RETURNING id`,
      [
        secretHash,
        JSON.stringify(channels || []),
        dvr_model || null,
        connector_version || null,
      ],
    );
    const deviceId = rows[0].id;

    // Replace pending token with a device-bound token the mobile app will use in /devices/pair
    await redis.del(`qr:pending:${token}`);
    await redis.setex(`qr:${token}`, QR_TTL_SEC, JSON.stringify({ deviceId }));

    return { device_id: deviceId, device_secret: deviceSecret };
  });
}
