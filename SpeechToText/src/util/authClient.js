import AsyncStorage from '@react-native-async-storage/async-storage';
import { CLOUD_API_URL, API_URL } from './env';

const BASE = () => CLOUD_API_URL || API_URL || '';

const KEYS = {
  accessToken: 'auth:access_token',
  refreshToken: 'auth:refresh_token',
  user: 'auth:user',
};

// ── Token storage ─────────────────────────────────────────────────────────────

export async function getAccessToken() {
  return AsyncStorage.getItem(KEYS.accessToken);
}

export async function getAuthHeader() {
  const token = await getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function storeSession({ access_token, refresh_token, user }) {
  await Promise.all([
    AsyncStorage.setItem(KEYS.accessToken, access_token),
    AsyncStorage.setItem(KEYS.refreshToken, refresh_token),
    user ? AsyncStorage.setItem(KEYS.user, JSON.stringify(user)) : Promise.resolve(),
  ]);
}

export async function clearSession() {
  await Promise.all(Object.values(KEYS).map((k) => AsyncStorage.removeItem(k)));
}

export async function getStoredUser() {
  const raw = await AsyncStorage.getItem(KEYS.user);
  return raw ? JSON.parse(raw) : null;
}

// ── Auth API calls ────────────────────────────────────────────────────────────

export async function register(email, password) {
  const res = await fetch(`${BASE()}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Registration failed');
  await storeSession(data);
  return data.user;
}

export async function login(email, password) {
  const res = await fetch(`${BASE()}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Login failed');
  await storeSession(data);
  return data.user;
}

export async function refreshToken() {
  const refresh_token = await AsyncStorage.getItem(KEYS.refreshToken);
  if (!refresh_token) throw new Error('No refresh token');
  const res = await fetch(`${BASE()}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token }),
  });
  const data = await res.json();
  if (!res.ok) {
    await clearSession();
    throw new Error('Session expired - please log in again');
  }
  await storeSession({ ...data, user: null });
}

export async function logout() {
  const [access_token, refresh_token] = await Promise.all([
    AsyncStorage.getItem(KEYS.accessToken),
    AsyncStorage.getItem(KEYS.refreshToken),
  ]);
  // Best-effort server-side revocation
  fetch(`${BASE()}/auth/logout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(access_token ? { Authorization: `Bearer ${access_token}` } : {}),
    },
    body: JSON.stringify({ refresh_token }),
  }).catch(() => {});
  await clearSession();
}

export async function isLoggedIn() {
  const token = await getAccessToken();
  return !!token;
}
