import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet,
  ActivityIndicator, Alert, ScrollView, TextInput,
} from 'react-native';
import { generateQR, pairDevice } from '../../util/apiClient';

export default function QRPairingScreen({ navigation }) {
  const [token, setToken] = useState(null);
  const [cloudUrl, setCloudUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [pairing, setPairing] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState(null);
  const [expiresIn, setExpiresIn] = useState(300);
  const timerRef = useRef(null);

  // Step 1 — generate token as soon as screen opens
  useEffect(() => {
    fetchToken();
    return () => clearInterval(timerRef.current);
  }, []);

  // Countdown timer
  useEffect(() => {
    if (!token) return;
    setExpiresIn(300);
    timerRef.current = setInterval(() => {
      setExpiresIn((s) => {
        if (s <= 1) {
          clearInterval(timerRef.current);
          setToken(null);
          setError('Token expired. Tap Refresh to generate a new one.');
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(timerRef.current);
  }, [token]);

  const fetchToken = async () => {
    try {
      setLoading(true);
      setError(null);
      clearInterval(timerRef.current);
      const data = await generateQR();
      setToken(data.token);
      setCloudUrl(data.cloud_url);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Step 2 — after user runs connector --pair and enters the token,
  // press this to claim the device on the cloud
  const handleClaim = async () => {
    if (!token) return;
    try {
      setPairing(true);
      await pairDevice(token, name.trim() || undefined);
      clearInterval(timerRef.current);
      Alert.alert('Device added!', 'Your DVR is now linked to your account.', [
        { text: 'OK', onPress: () => navigation.goBack() },
      ]);
    } catch (err) {
      Alert.alert('Pairing failed', err.message + '\n\nMake sure you ran connector.exe --pair and entered the token first.');
    } finally {
      setPairing(false);
    }
  };

  const minutes = String(Math.floor(expiresIn / 60)).padStart(2, '0');
  const seconds = String(expiresIn % 60).padStart(2, '0');

  return (
    <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>Add DVR</Text>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#1a237e" />
          <Text style={styles.loadingText}>Generating pairing token...</Text>
        </View>
      ) : error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity style={styles.refreshBtn} onPress={fetchToken}>
            <Text style={styles.refreshBtnText}>Generate New Token</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <>
          {/* ── Step 1 ── */}
          <View style={styles.step}>
            <Text style={styles.stepNum}>Step 1</Text>
            <Text style={styles.stepTitle}>Copy this token</Text>
            <Text style={styles.stepDesc}>
              Open a terminal on your PC or Raspberry Pi and run:
            </Text>
            <View style={styles.codeBox}>
              <Text style={styles.code}>connector.exe --pair</Text>
            </View>
            <Text style={styles.stepDesc}>
              When it asks for a token, paste this:
            </Text>
            <View style={styles.tokenBox}>
              <Text selectable style={styles.tokenText}>{token}</Text>
            </View>
            <View style={styles.row}>
              <Text style={styles.expiry}>Expires in {minutes}:{seconds}</Text>
              <TouchableOpacity onPress={fetchToken}>
                <Text style={styles.refreshLink}>Refresh</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* ── Step 2 ── */}
          <View style={styles.step}>
            <Text style={styles.stepNum}>Step 2</Text>
            <Text style={styles.stepTitle}>Name your device (optional)</Text>
            <TextInput
              style={styles.input}
              placeholder="e.g. Office DVR"
              placeholderTextColor="#9e9e9e"
              value={name}
              onChangeText={setName}
            />
          </View>

          {/* ── Step 3 ── */}
          <View style={styles.step}>
            <Text style={styles.stepNum}>Step 3</Text>
            <Text style={styles.stepTitle}>Press Claim after connector finishes</Text>
            <Text style={styles.stepDesc}>
              Once the connector terminal shows "Pairing successful", press the button below.
            </Text>
          </View>

          <TouchableOpacity
            style={[styles.claimBtn, pairing && styles.claimBtnDisabled]}
            onPress={handleClaim}
            disabled={pairing}
          >
            {pairing
              ? <ActivityIndicator color="#fff" />
              : <Text style={styles.claimBtnText}>Claim Device</Text>}
          </TouchableOpacity>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 24, backgroundColor: '#f5f6fa', flexGrow: 1 },
  title: { fontSize: 26, fontWeight: '700', color: '#1a237e', marginBottom: 20 },
  center: { alignItems: 'center', marginTop: 40 },
  loadingText: { color: '#607d8b', marginTop: 12 },
  errorBox: { backgroundColor: '#ffebee', borderRadius: 10, padding: 16, alignItems: 'center' },
  errorText: { color: '#c62828', marginBottom: 12, textAlign: 'center' },
  refreshBtn: { backgroundColor: '#1a237e', borderRadius: 8, paddingHorizontal: 20, paddingVertical: 10 },
  refreshBtnText: { color: '#fff', fontWeight: '600' },
  step: {
    backgroundColor: '#fff', borderRadius: 12, padding: 16,
    marginBottom: 12, elevation: 1,
  },
  stepNum: { fontSize: 11, fontWeight: '700', color: '#1a237e', letterSpacing: 1, marginBottom: 2 },
  stepTitle: { fontSize: 16, fontWeight: '700', color: '#212121', marginBottom: 8 },
  stepDesc: { fontSize: 13, color: '#607d8b', marginBottom: 8, lineHeight: 19 },
  codeBox: {
    backgroundColor: '#e8eaf6', borderRadius: 8, padding: 10, marginBottom: 8,
  },
  code: { fontFamily: 'monospace', color: '#1a237e', fontSize: 13 },
  tokenBox: {
    backgroundColor: '#1a237e', borderRadius: 10, padding: 14, marginBottom: 8,
  },
  tokenText: {
    color: '#fff', fontFamily: 'monospace', fontSize: 12,
    letterSpacing: 0.5, lineHeight: 20,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  expiry: { fontSize: 12, color: '#9e9e9e' },
  refreshLink: { fontSize: 12, color: '#1a237e', fontWeight: '600' },
  input: {
    backgroundColor: '#f5f6fa', borderRadius: 8, padding: 12,
    fontSize: 14, borderWidth: 1, borderColor: '#e0e0e0', color: '#212121',
  },
  claimBtn: {
    backgroundColor: '#1a237e', borderRadius: 12, padding: 18,
    alignItems: 'center', marginTop: 8,
  },
  claimBtnDisabled: { opacity: 0.6 },
  claimBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
