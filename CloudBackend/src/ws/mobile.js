import { requireAuth } from '../middleware/auth.js';
import { sendToConnector } from './tunnel.js';
import { query } from '../db/pool.js';

export default async function mobileWs(fastify) {
  // Shared map of active mobile sessions: Map<sessionId, { socket, deviceId, channel, userId }>
  fastify.mobileSockets = new Map();

  // wss://<host>/mobile/:sessionId
  // Mobile app must pass JWT as query param ?token=<jwt> (headers not available for WS handshake in browsers/RN)
  fastify.get('/mobile/:sessionId', { websocket: true }, async (socket, request) => {
    const { sessionId } = request.params;
    const token = request.query.token;

    // Verify JWT
    let user;
    try {
      user = fastify.jwt.verify(token);
    } catch {
      socket.close(4001, 'Invalid token');
      return;
    }

    fastify.log.info({ sessionId, userId: user.sub }, 'Mobile client connected');
    fastify.mobileSockets.set(sessionId, { socket, deviceId: null, channel: null, userId: user.sub });

    socket.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        await handleMobileMessage(fastify, sessionId, user, msg, socket);
      } catch (e) {
        fastify.log.warn({ sessionId, e: e.message }, 'Bad message from mobile');
      }
    });

    socket.on('close', () => {
      const info = fastify.mobileSockets.get(sessionId);
      // Tell connector to stop the stream if one was started
      if (info?.deviceId && info?.channel) {
        sendToConnector(info.deviceId, { type: 'stop_stream', session_id: sessionId, channel: info.channel });
      }
      fastify.mobileSockets.delete(sessionId);
      fastify.log.info({ sessionId }, 'Mobile client disconnected');
    });

    socket.on('error', (err) => {
      fastify.log.error({ sessionId, err: err.message }, 'Mobile socket error');
    });
  });
}

async function handleMobileMessage(fastify, sessionId, user, msg, socket) {
  if (msg.type === 'start_stream') {
    const { device_id, channel } = msg;
    if (!device_id || !channel) {
      socket.send(JSON.stringify({ type: 'error', message: 'device_id and channel required' }));
      return;
    }

    // Verify device belongs to user
    const { rows } = await query(
      'SELECT id FROM devices WHERE id = $1 AND owner_user_id = $2',
      [device_id, user.sub],
    );
    if (!rows[0]) {
      socket.send(JSON.stringify({ type: 'error', message: 'Device not found or not yours' }));
      return;
    }

    // Register session context so tunnel.js can route stream_ready back here
    const info = fastify.mobileSockets.get(sessionId);
    if (info) {
      info.deviceId = device_id;
      info.channel = channel;
    }

    const sent = sendToConnector(device_id, {
      type: 'start_stream',
      session_id: sessionId,
      channel,
      start_time: msg.start_time || null,
      end_time: msg.end_time || null,
    });

    if (!sent) {
      socket.send(JSON.stringify({ type: 'error', message: 'Connector offline' }));
    }
  }

  if (msg.type === 'stop_stream') {
    const info = fastify.mobileSockets.get(sessionId);
    if (info?.deviceId) {
      sendToConnector(info.deviceId, { type: 'stop_stream', session_id: sessionId, channel: info.channel });
      info.deviceId = null;
      info.channel = null;
    }
  }

  if (msg.type === 'ptz') {
    const { device_id, channel, direction } = msg;
    sendToConnector(device_id, { type: 'ptz', session_id: sessionId, channel, direction });
  }
}
