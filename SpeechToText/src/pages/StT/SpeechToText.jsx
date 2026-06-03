import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, Alert,
  PermissionsAndroid, Platform, ActivityIndicator, ScrollView,
} from 'react-native';
import AudioRecord from 'react-native-audio-record';
import { checkHealth, transcribeAudio } from '../../util/apiClient';
import { useNavigation, useRoute } from '@react-navigation/native';

const LANGUAGES = [
  { label: 'English', code: 'en' },
  { label: 'Tamil', code: 'ta' },
  { label: 'Hindi', code: 'hi' },
];

export default function SpeechToText() {
  const navigation = useNavigation();
  const route = useRoute();
  const defaultChannel = route.params?.channel || null;

  // ── server state ─────────────────────────────────────────────────────────
  const [serverReady, setServerReady] = useState(false);
  const [checkingServer, setCheckingServer] = useState(true);

  // ── recording state ───────────────────────────────────────────────────────
  const [selectedLang, setSelectedLang] = useState('ta');
  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);

  // ── result state ──────────────────────────────────────────────────────────
  const [transcript, setTranscript] = useState('');
  const [entities, setEntities] = useState(null); // { camera, date, start_time, end_time, ... }
  const [intent, setIntent] = useState(null);
  const [statusMsg, setStatusMsg] = useState('');

  const abortRef = useRef(null);

  // ── init ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    AudioRecord.init({
      sampleRate: 16000,
      channels: 1,
      bitsPerSample: 16,
      audioSource: 6,
      wavFile: 'audio.wav',
    });
    requestMicPerm();
    pingServer();
    return () => { AudioRecord.stop(); };
  }, []);

  const pingServer = async () => {
    try {
      setCheckingServer(true);
      setStatusMsg('Connecting to speech server...');
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const id = setTimeout(() => ctrl.abort(), 30000);
      await checkHealth(ctrl.signal);
      clearTimeout(id);
      setServerReady(true);
      setStatusMsg('Ready. Tap the mic and speak.');
    } catch {
      setServerReady(false);
      setStatusMsg('Speech server not reachable. Make sure it is running.');
    } finally {
      setCheckingServer(false);
    }
  };

  const requestMicPerm = async () => {
    if (Platform.OS !== 'android') return;
    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      { title: 'Microphone', message: 'Needed for voice commands', buttonPositive: 'Allow' },
    );
    if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
      Alert.alert('Permission required', 'Microphone access is needed for voice commands.');
    }
  };

  // ── recording ─────────────────────────────────────────────────────────────
  const startListening = async () => {
    setIsListening(true);
    setTranscript('');
    setEntities(null);
    setIntent(null);
    setStatusMsg('Listening...');
    AudioRecord.start();
  };

  const stopListening = async () => {
    try {
      const audioFile = await AudioRecord.stop();
      setIsListening(false);
      if (audioFile) await processAudio(audioFile);
    } catch (e) {
      setIsListening(false);
      setStatusMsg('Recording error. Try again.');
    }
  };

  // ── transcription + NLP ───────────────────────────────────────────────────
  const processAudio = async (audioPath) => {
    setIsProcessing(true);
    setStatusMsg('Processing...');
    try {
      const form = new FormData();
      form.append('file', { uri: `file://${audioPath}`, type: 'audio/wav', name: 'audio.wav' });
      form.append('language', selectedLang);
      form.append('translate_if_tamil', 'true');
      form.append('translation_mode', 'none');
      form.append('run_nlp', 'true');

      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const timer = setTimeout(() => ctrl.abort(), 300000);
      const result = await transcribeAudio(form, ctrl.signal);
      clearTimeout(timer);

      if (!result) { setStatusMsg('No speech detected.'); return; }

      // ── display transcript in spoken language ─────────────────────────────
      const lang = (result.language || '').toLowerCase();
      const isNonEn = lang && !lang.startsWith('en');
      const shown = isNonEn
        ? result.text
        : (result.high_level_translation || result.literal_translation || result.text);
      setTranscript(shown?.trim() || '');

      // ── NLP result ────────────────────────────────────────────────────────
      const nlp = result.nlp;
      if (nlp?.intent === 'playback') {
        setIntent('playback');
        // Collapse single-day range
        const e = { ...(nlp.entities || {}) };
        if (e.date_range_start && e.date_range_end && e.date_range_start === e.date_range_end) {
          if (!e.date) e.date = e.date_range_start;
          delete e.date_range_start; delete e.date_range_end;
        }
        if (defaultChannel && !e.camera) e.camera = String(defaultChannel);
        setEntities(e);

        if (result.playback_url) {
          setStatusMsg('Found footage. Opening...');
          setTimeout(() => {
            navigation.navigate('CCTV', {
              playbackUrl: result.playback_url,
              camera: e.camera,
              alternates: result.playback_alternates || [],
              expected: result.playback_expected || null,
            });
          }, 600);
        } else {
          setStatusMsg('Could not build a playback URL. Check server CCTV_HOST setting.');
        }
      } else {
        setIntent(nlp?.intent || null);
        setEntities(nlp?.entities || null);
        setStatusMsg(nlp?.intent ? `Detected: ${nlp.intent}` : 'Tap mic and say a playback command.');
      }
    } catch (e) {
      if (e.name === 'AbortError') {
        setStatusMsg('Timed out. Speak a shorter command and try again.');
      } else {
        setStatusMsg(`Error: ${e.message}`);
      }
    } finally {
      setIsProcessing(false);
    }
  };

  // ── UI helpers ────────────────────────────────────────────────────────────
  const canRecord = serverReady && !isProcessing && !checkingServer;
  const micActive = isListening;

  const entityRows = entities
    ? Object.entries(entities)
        .filter(([, v]) => v && !String(v).includes('assumed'))
        .map(([k, v]) => ({ key: k.replace(/_/g, ' '), val: String(v) }))
    : [];

  return (
    <View style={styles.root}>
      {/* ── header ── */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
          <Text style={styles.backTxt}>{'<'}</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Voice Command</Text>
        <View style={styles.serverDot}>
          {checkingServer
            ? <ActivityIndicator size="small" color="#fff" />
            : <View style={[styles.dot, serverReady ? styles.dotGreen : styles.dotRed]} />}
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">

        {/* ── language selector ── */}
        <View style={styles.langRow}>
          {LANGUAGES.map((l) => (
            <TouchableOpacity
              key={l.code}
              style={[styles.langChip, selectedLang === l.code && styles.langChipActive]}
              onPress={() => setSelectedLang(l.code)}
            >
              <Text style={[styles.langChipTxt, selectedLang === l.code && styles.langChipTxtActive]}>
                {l.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* ── status message ── */}
        <Text style={styles.statusMsg}>{statusMsg}</Text>

        {/* ── mic button ── */}
        <TouchableOpacity
          style={[styles.micBtn, micActive && styles.micBtnActive, !canRecord && !micActive && styles.micBtnDisabled]}
          onPress={micActive ? stopListening : startListening}
          disabled={!canRecord && !micActive}
          activeOpacity={0.8}
        >
          {isProcessing
            ? <ActivityIndicator size="large" color="#fff" />
            : <Text style={styles.micIcon}>{micActive ? 'Stop' : 'Speak'}</Text>}
        </TouchableOpacity>
        <Text style={styles.micHint}>
          {micActive ? 'Tap to stop recording' : canRecord ? 'Tap to start' : ''}
        </Text>

        {/* ── transcript ── */}
        {transcript !== '' && (
          <View style={styles.card}>
            <Text style={styles.cardLabel}>You said</Text>
            <Text style={styles.cardText}>{transcript}</Text>
          </View>
        )}

        {/* ── extracted details ── */}
        {entityRows.length > 0 && (
          <View style={[styles.card, intent === 'playback' ? styles.cardPlayback : styles.cardOther]}>
            <Text style={styles.cardLabel}>
              {intent === 'playback' ? 'Playback Details' : `Intent: ${intent}`}
            </Text>
            {entityRows.map(({ key, val }) => (
              <View key={key} style={styles.entityRow}>
                <Text style={styles.entityKey}>{key}</Text>
                <Text style={styles.entityVal}>{val}</Text>
              </View>
            ))}
          </View>
        )}

        {/* ── server not ready warning ── */}
        {!serverReady && !checkingServer && (
          <View style={styles.warnBox}>
            <Text style={styles.warnTxt}>Speech server is not running.</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={pingServer}>
              <Text style={styles.retryTxt}>Retry</Text>
            </TouchableOpacity>
          </View>
        )}

      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f5f6fa' },

  header: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#1a237e', paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16,
  },
  backBtn: { marginRight: 12, padding: 4 },
  backTxt: { color: '#fff', fontSize: 20, fontWeight: '700' },
  headerTitle: { flex: 1, color: '#fff', fontSize: 18, fontWeight: '700' },
  serverDot: { width: 24, height: 24, justifyContent: 'center', alignItems: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  dotGreen: { backgroundColor: '#69f0ae' },
  dotRed: { backgroundColor: '#ff5252' },

  body: { padding: 24, alignItems: 'center' },

  langRow: { flexDirection: 'row', gap: 10, marginBottom: 24 },
  langChip: {
    paddingHorizontal: 18, paddingVertical: 8,
    borderRadius: 20, borderWidth: 1.5, borderColor: '#c5cae9',
    backgroundColor: '#fff',
  },
  langChipActive: { backgroundColor: '#1a237e', borderColor: '#1a237e' },
  langChipTxt: { color: '#5c6bc0', fontWeight: '600', fontSize: 13 },
  langChipTxtActive: { color: '#fff' },

  statusMsg: {
    fontSize: 14, color: '#607d8b', marginBottom: 32,
    textAlign: 'center', minHeight: 20,
  },

  micBtn: {
    width: 130, height: 130, borderRadius: 65,
    backgroundColor: '#1a237e', justifyContent: 'center', alignItems: 'center',
    elevation: 8, marginBottom: 12,
  },
  micBtnActive: { backgroundColor: '#c62828' },
  micBtnDisabled: { backgroundColor: '#b0bec5' },
  micIcon: { color: '#fff', fontSize: 18, fontWeight: '700' },
  micHint: { fontSize: 12, color: '#9e9e9e', marginBottom: 32 },

  card: {
    width: '100%', backgroundColor: '#fff', borderRadius: 14,
    padding: 16, marginBottom: 14, elevation: 1,
  },
  cardPlayback: { borderLeftWidth: 4, borderLeftColor: '#1a237e' },
  cardOther: { borderLeftWidth: 4, borderLeftColor: '#78909c' },
  cardLabel: { fontSize: 11, fontWeight: '700', color: '#9e9e9e', letterSpacing: 1, marginBottom: 8 },
  cardText: { fontSize: 15, color: '#212121', lineHeight: 22 },

  entityRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 },
  entityKey: { fontSize: 13, color: '#607d8b', textTransform: 'capitalize' },
  entityVal: { fontSize: 13, color: '#1a237e', fontWeight: '600' },

  warnBox: {
    backgroundColor: '#fff3e0', borderRadius: 12, padding: 16,
    width: '100%', alignItems: 'center', marginTop: 8,
  },
  warnTxt: { color: '#e65100', fontSize: 13, marginBottom: 10 },
  retryBtn: { backgroundColor: '#e65100', borderRadius: 8, paddingHorizontal: 20, paddingVertical: 8 },
  retryTxt: { color: '#fff', fontWeight: '700', fontSize: 13 },
});
