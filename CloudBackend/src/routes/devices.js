import bcrypt from 'bcrypt';
import { query } from '../db/pool.js';
import { redis } from '../db/redis.js';
import { requireAuth } from '../middleware/auth.js';
import { connectorSockets } from '../ws/tunnel.js';

export default async function deviceRoutes(fastify) {
  // GET /devices — list authenticated user's devices
  fastify.get('/devices', { preHandler: requireAuth }, async (request) => {
    const userId = request.user.sub;
    const { rows } = await query(
      `SELECT id, name, channels_json, dvr_model, connector_version, last_seen, created_at
       FROM devices WHERE owner_user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return rows.map((d) => ({
      ...d,
      online: connectorSockets.has(d.id),
    }));
  });

  // GET /devices/:id — single device detail
  fastify.get('/devices/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params;
    const userId = request.user.sub;
    const { rows } = await query(
      'SELECT id, name, channels_json, dvr_model, connector_version, last_seen, created_at FROM devices WHERE id = $1 AND owner_user_id = $2',
      [id, userId],
    );
    if (!rows[0]) return reply.code(404).send({ error: 'Device not found' });
    return { ...rows[0], online: connectorSockets.has(id) };
  });

  // POST /devices/pair — bind a QR-paired device to the authenticated user
  fastify.post('/devices/pair', { preHandler: requireAuth }, async (request, reply) => {
    const { token, name } = request.body || {};
    if (!token) return reply.code(400).send({ error: 'token required' });
    const userId = request.user.sub;

    const stored = await redis.get(`qr:${token}`);
    if (!stored) return reply.code(404).send({ error: 'QR token not found or expired' });
    const { deviceId } = JSON.parse(stored);

    // Assign the device to this user
    const { rows } = await query(
      `UPDATE devices SET owner_user_id = $1, name = COALESCE($2, name)
       WHERE id = $3 AND owner_user_id IS NULL
       RETURNING id, name, channels_json, created_at`,
      [userId, name || null, deviceId],
    );
    if (!rows[0]) return reply.code(409).send({ error: 'Device already claimed or not found' });

    await redis.del(`qr:${token}`);
    return reply.code(201).send(rows[0]);
  });

  // GET /devices/:id/status — lightweight polling fallback when WebSocket is unavailable
  fastify.get('/devices/:id/status', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params;
    const userId = request.user.sub;
    const { rows } = await query(
      'SELECT id, last_seen FROM devices WHERE id = $1 AND owner_user_id = $2',
      [id, userId],
    );
    if (!rows[0]) return reply.code(404).send({ error: 'Device not found' });
    return {
      device_id: id,
      online: connectorSockets.has(id),
      last_seen: rows[0].last_seen,
    };
  });

  // DELETE /devices/:id — remove a device
  fastify.delete('/devices/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params;
    const userId = request.user.sub;
    const { rowCount } = await query(
      'DELETE FROM devices WHERE id = $1 AND owner_user_id = $2',
      [id, userId],
    );
    if (!rowCount) return reply.code(404).send({ error: 'Device not found' });
    // Disconnect active connector if present
    const ws = connectorSockets.get(id);
    if (ws) ws.close(1000, 'device deleted');
    return { ok: true };
  });
}
