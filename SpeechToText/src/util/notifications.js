// Push notification scaffold - registers the FCM token with the cloud backend.
// To activate: install @react-native-firebase/app and @react-native-firebase/messaging,
// add google-services.json (Android) / GoogleService-Info.plist (iOS), then
// uncomment the firebase import below. Until then this module is a safe no-op.
//
// import messaging from '@react-native-firebase/messaging';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuthHeader } from './authClient';
import { CLOUD_API_URL, API_URL } from './env';

const FCM_TOKEN_KEY = 'fcm:token';

/**
 * Call once on app start (after login) to register or refresh the FCM token.
 * No-ops silently if Firebase is not yet installed.
 */
export async function registerPushToken() {
  try {
    // Guard: if firebase/messaging is not installed, bail out quietly
    let messaging;
    try {
      messaging = require('@react-native-firebase/messaging').default;
    } catch {
      return; // Firebase not installed yet
    }

    const authStatus = await messaging().requestPermission();
    const enabled =
      authStatus === messaging.AuthorizationStatus.AUTHORIZED ||
      authStatus === messaging.AuthorizationStatus.PROVISIONAL;

    if (!enabled) return;

    const token = await messaging().getToken();
    if (!token) return;

    const stored = await AsyncStorage.getItem(FCM_TOKEN_KEY);
    if (stored === token) return; // Already registered this token

    const baseUrl = CLOUD_API_URL || API_URL || '';
    const authHeader = await getAuthHeader();
    const res = await fetch(`${baseUrl}/notifications/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader },
      body: JSON.stringify({ fcm_token: token, platform: 'android' }),
    });

    if (res.ok) {
      await AsyncStorage.setItem(FCM_TOKEN_KEY, token);
    }
  } catch (err) {
    console.warn('[notifications] push registration failed:', err.message);
  }
}
