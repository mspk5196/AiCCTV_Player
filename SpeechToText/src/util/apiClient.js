import { API_URL, CLOUD_API_URL } from './env';
import { getAuthHeader, refreshToken } from './authClient';

const getBaseUrl = (useCloud = false) =>
  (useCloud ? CLOUD_API_URL : API_URL) || API_URL || '';

// ── Core fetch wrapper ────────────────────────────────────────────────────────

export const fetchApi = async (endpoint, options = {}, useCloud = false) => {
  const doFetch = async () => {
    const authHeader = options.authRequired ? await getAuthHeader() : {};
    const response = await fetch(`${getBaseUrl(useCloud)}${endpoint}`, {
      ...options,
      headers: {
        // Only set JSON content-type when there is a body to send
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...authHeader,
        ...options.headers,
      },
    });
    return response;
  };

  let response = await doFetch();

  // Auto-retry once after refreshing token on 401
  if (response.status === 401 && options.authRequired) {
    try {
      await refreshToken();
      response = await doFetch();
    } catch {
      throw new Error('Session expired - please log in again');
    }
  }

  if (!response.ok) {
    throw new Error(`API request failed with status: ${response.status}`);
  }
  return response.json();
};

// ── Speech / STT backend ──────────────────────────────────────────────────────

export const checkHealth = async (signal) => {
  const response = await fetch(`${getBaseUrl()}/health`, { signal });
  if (!response.ok) throw new Error(`Health check failed: ${response.status}`);
  return response.json();
};

export const transcribeAudio = async (formData, signal) => {
  const response = await fetch(`${getBaseUrl()}/transcribe`, {
    method: 'POST',
    body: formData,
    signal,
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err?.error || `Transcription failed: ${response.status}`);
  }
  return response.json();
};

export const markPlaybackSuccess = async (pattern, channel) => {
  const body = new FormData();
  body.append('pattern', pattern);
  body.append('channel', String(channel));
  const response = await fetch(`${getBaseUrl()}/playback/mark_success`, {
    method: 'POST',
    body,
  });
  return response.json().catch(() => ({ ok: false }));
};

export const getPlayerConfig = async () => {
  try {
    return await fetchApi('/config/player');
  } catch {
    return {
      auto_stop_playback: true,
      player_controls: true,
      progress_bar: true,
      loading_indicator: true,
    };
  }
};

// ── Cloud backend (auth-protected) ───────────────────────────────────────────

export const getDevices = () =>
  fetchApi('/devices', { authRequired: true }, true);

export const pairDevice = (token, name) =>
  fetchApi('/devices/pair', {
    method: 'POST',
    authRequired: true,
    body: JSON.stringify({ token, name }),
  }, true);

export const deleteDevice = (id) =>
  fetchApi(`/devices/${id}`, { method: 'DELETE', authRequired: true }, true);

export const generateQR = () =>
  fetchApi('/qr/generate', { method: 'POST', authRequired: true }, true);
