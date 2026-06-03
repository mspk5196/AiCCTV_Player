import bcrypt from 'bcrypt';
import { query } from '../db/pool.js';

// Active connector connections: Map<deviceId, WebSocket>
export const connectorSockets = new Map();

const PING_INTERVAL_MS = 30_000;

export default async function tunnelWs(fastify) {
  // wss://<host>/connector/:deviceId
  fastify.get('/connector/:deviceId', { websocket: true }, async (socket, request) => {
    const { deviceId } = request.params;
    const deviceSecret = request.headers['x-device-secret'];

    if (!deviceSecret) {
      socket.close(4001, 'x-device-secret header required');
      return;
    }

    // Verify device secret against stored hash
    const { rows } = await query(
      'SELECT id, device_secret_hash FROM devices WHERE id = $1',
      [deviceId],
    );
    const device = rows[0];
    if (!device) {
      socket.close(4004, 'Device not found');
      return;
    }
    const valid = await bcrypt.compare(deviceSecret, device.device_secret_hash);
    if (!valid) {
      socket.close(4003, 'Invalid device secret');
      return;
    }

    // Reject duplicate connections for the same device
    const existing = connectorSockets.get(deviceId);
    if (existing && existing.readyState < 2) {
      existing.close(1000, 'replaced by newer connection');
    }

    connectorSockets.set(deviceId, socket);
    await query('UPDATE devices SET last_seen = NOW() WHERE id = $1', [deviceId]);
    fastify.log.info({ deviceId }, 'Connector connected');

    // Keepalive ping
    const pingTimer = setInterval(() => {
      if (socket.readyState === 1) socket.ping();
    }, PING_INTERVAL_MS);

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        handleConnectorMessage(fastify, deviceId, msg);
      } catch (e) {
        fastify.log.warn({ deviceId, e: e.message }, 'Bad message from connector');
      }
    });

    socket.on('close', () => {
      clearInterval(pingTimer);
      if (connectorSockets.get(deviceId) === socket) {
        connectorSockets.delete(deviceId);
      }
      fastify.log.info({ deviceId }, 'Connector disconnected');
    });

    socket.on('error', (err) => {
      fastify.log.error({ deviceId, err: err.message }, 'Connector socket error');
    });
  });
}

// Send a command to a connector; returns false if not connected.
export function sendToConnector(deviceId, message) {
  const ws = connectorSockets.get(deviceId);
  if (!ws || ws.readyState !== 1) return false;
  ws.send(JSON.stringify(message));
  return true;
}

// Route messages arriving from the connector to waiting mobile sessions.
function handleConnectorMessage(fastify, deviceId, msg) {
  fastify.log.debug({ deviceId, type: msg.type }, 'Connector message');

  if (msg.type === 'stream_ready') {
    // Broadcast HLS URL to all mobile sessions waiting on this device
    const { mobileSockets } = fastify;
    if (!mobileSockets) return;
    for (const [sessionId, info] of mobileSockets.entries()) {
      if (info.deviceId === deviceId && info.channel === msg.channel) {
        info.socket.send(JSON.stringify({ type: 'stream_ready', hls_url: msg.hls_url, sessionId }));
      }
    }
  }

  if (msg.type === 'register') {
    // Connector sends updated channel list on connect
    query(
      'UPDATE devices SET channels_json = $1, dvr_model = COALESCE($2, dvr_model), connector_version = COALESCE($3, connector_version), last_seen = NOW() WHERE id = $4',
      [JSON.stringify(msg.channels || []), msg.dvr_model || null, msg.connector_version || null, deviceId],
    ).catch(() => {});
  }
}
