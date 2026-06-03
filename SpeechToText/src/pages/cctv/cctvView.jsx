import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  View, StyleSheet, Text, TouchableOpacity, TextInput,
  ScrollView, PanResponder, ActivityIndicator,
} from 'react-native';
import { VLCPlayer } from 'react-native-vlc-media-player';
import { WebView } from 'react-native-webview';
import { CCTV_USER, CCTV_PASSWORD } from '../../util/env';
import { getPlayerConfig, markPlaybackSuccess } from '../../util/apiClient';
import { useNavigation } from '@react-navigation/native';

export default function DVRScreen({ route }) {
  const navigation = useNavigation();
  const playerRef = useRef(null);

  const [username] = useState(CCTV_USER);
  const [password] = useState(CCTV_PASSWORD);

  // ── route params ──────────────────────────────────────────────────────────
  const playbackUrlParam = route.params?.playbackUrl || null;
  const alternatesParam  = route.params?.alternates  || [];
  const cameraParam      = route.params?.camera      || route.params?.channel;
  const expected         = route.params?.expected    || null;
  const hlsMode          = route.params?.hlsMode     || false;
  const hlsUrl           = route.params?.hlsUrl      || null;

  // parse host/port from first URL so live-view fields are pre-filled
  const parseAuthority = (url) => {
    try {
      const m = (url || '').match(/^rtsp:\/\/[^@]+@([^/]+)/i);
      if (!m) return {};
      const [host, port] = m[1].split(':');
      return { host, port: port || '554' };
    } catch { return {}; }
  };
  const auth = parseAuthority(playbackUrlParam || alternatesParam[0]);

  const [ip, setIp]           = useState(auth.host || '');
  const [port, setPort]       = useState(auth.port || '554');
  const [channel] = useState(cameraParam ? String(parseInt(cameraParam, 10)) : '1');

  // ── player state ──────────────────────────────────────────────────────────
  const [altIndex, setAltIndex]           = useState(0);
  const [isPlaying, setIsPlaying]         = useState(true);
  const [reloadCount, setReloadCount]     = useState(0);
  const [useTcp, setUseTcp]               = useState(true);
  const [networkCachingMs, setCaching]    = useState(1500);
  const [lastError, setLastError]         = useState(null);
  const [isBuffering, setIsBuffering]     = useState(true);

  // ── auto-stop ─────────────────────────────────────────────────────────────
  const [autoStopEnabled, setAutoStopEnabled] = useState(true);
  const [countdownMs, setCountdownMs]         = useState(null);
  const [endedByTimer, setEndedByTimer]       = useState(false);
  const autoStopTimerRef = useRef(null);

  // ── zoom/pan ──────────────────────────────────────────────────────────────
  const [scale, setScale]         = useState(1);
  const [translate, setTranslate] = useState({ x: 0, y: 0 });
  const baseScaleRef        = useRef(1);
  const pinchStartDistRef   = useRef(null);
  const lastPanRef          = useRef({ x: 0, y: 0 });

  // ── manual builder ────────────────────────────────────────────────────────
  const [manualOpen, setManualOpen] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const [mpDate, setMpDate]               = useState(today);
  const [mpStart, setMpStart]             = useState('10:00');
  const [mpEnd, setMpEnd]                 = useState('11:00');
  const [mpCam, setMpCam]                 = useState(cameraParam || '1');
  const [mpPattern, setMpPattern]         = useState('/Streaming/tracks/{ch}?starttime={st}Z&endtime={et}Z');
  const [mpChannelMode, setMpChannelMode] = useState('auto');
  const [manualUrl, setManualUrl]         = useState('');

  const [, setPlayerConfig] = useState({
    auto_stop_playback: true, player_controls: true,
    progress_bar: true, loading_indicator: true,
  });

  const mode = playbackUrlParam ? 'playback' : 'live';
  const alternates = alternatesParam;

  // ── url helpers ───────────────────────────────────────────────────────────
  const buildManual = useCallback(() => {
    try {
      const base = mpDate.replace(/-/g, '');
      const norm = (t) => {
        const p = t.split(':');
        return p[0].padStart(2, '0') + (p[1] ? p[1].padStart(2, '0') : '00') + '00';
      };
      const st = base + 'T' + norm(mpStart);
      const et = base + 'T' + norm(mpEnd);
      const camInt = parseInt(mpCam || '1', 10);
      let ch = mpChannelMode === 'raw' ? mpCam
        : (camInt < 10 ? camInt.toString().padStart(2, '0') + '01' : camInt + '01');
      let pat = mpPattern.replace('{channel}', ch).replace('{ch}', ch);
      if (!pat.includes('{st}')) pat += (pat.includes('?') ? '&' : '?') + 'starttime={st}Z&endtime={et}Z';
      pat = pat.replace('{st}', st).replace('{et}', et);
      const full = pat.startsWith('rtsp://')
        ? pat
        : `rtsp://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${ip}:${port}${pat}`;
      setManualUrl(full);
      setAltIndex(0);
      setReloadCount(c => c + 1);
    } catch (e) { setManualUrl('ERROR: ' + e.message); }
  }, [mpDate, mpStart, mpEnd, mpCam, mpPattern, mpChannelMode, username, password, ip, port]);

  const getRtspUrl = useCallback(() => {
    if (manualUrl) return manualUrl;
    if (playbackUrlParam) return alternates[Math.min(altIndex, alternates.length - 1)] || playbackUrlParam;
    return `rtsp://${username}:${password}@${ip}:${port}/Streaming/Channels/${channel}01`;
  }, [manualUrl, playbackUrlParam, alternates, altIndex, username, password, ip, port, channel]);

  const sanitizedUrl = getRtspUrl().replace(/:\/\/.*?:.*?@/, '://***:***@');

  const mediaOptions = [
    useTcp ? '--rtsp-tcp' : '--rtsp-mcast',
    `--network-caching=${networkCachingMs}`,
    useTcp ? `--tcp-caching=${networkCachingMs}` : '',
    '--no-stats', '--no-drop-late-frames', '--no-skip-frames',
    '--avcodec-hw=AUTO', '--ffmpeg-hw-decoding',
    '--codec=h264,h265,mpeg2video,vp8,vp9',
    '--sout-keep', '--clock-synchro=1', '--file-caching=5000',
  ].filter(Boolean);

  // ── expected duration ─────────────────────────────────────────────────────
  const getExpectedDurationMs = useCallback(() => {
    if (expected?.duration_ms > 0) return expected.duration_ms;
    if (expected?.start_local_iso && expected?.end_local_iso) {
      const diff = Date.parse(expected.end_local_iso) - Date.parse(expected.start_local_iso);
      return Math.max(0, diff);
    }
    return 0;
  }, [expected]);

  const formatMs = (ms) => {
    if (ms == null) return '';
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;
  };

  // ── zoom/pan responder ────────────────────────────────────────────────────
  const clamp = (v, mn, mx) => Math.max(mn, Math.min(mx, v));
  const panResponder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: (e) => (e.nativeEvent.touches || []).length === 2 || scale > 1,
    onMoveShouldSetPanResponder: (e, g) => {
      const t = (e.nativeEvent.touches || []).length;
      return t === 2 || (scale > 1 && (Math.abs(g.dx) + Math.abs(g.dy)) > 4);
    },
    onStartShouldSetPanResponderCapture: (e) => (e.nativeEvent.touches || []).length === 2 || scale > 1,
    onMoveShouldSetPanResponderCapture: (e) => (e.nativeEvent.touches || []).length === 2 || scale > 1,
    onPanResponderGrant: (e) => {
      lastPanRef.current = { ...translate };
      baseScaleRef.current = scale;
      const t = e.nativeEvent.touches || [];
      if (t.length === 2) {
        pinchStartDistRef.current = Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY);
      } else { pinchStartDistRef.current = null; }
    },
    onPanResponderMove: (e, g) => {
      const t = e.nativeEvent.touches || [];
      if (t.length === 2 && pinchStartDistRef.current) {
        const dist = Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY);
        setScale(clamp((dist / pinchStartDistRef.current) * baseScaleRef.current, 1, 4));
      } else if (t.length === 1) {
        setTranslate({ x: lastPanRef.current.x + g.dx, y: lastPanRef.current.y + g.dy });
      }
    },
    onPanResponderRelease: () => {
      baseScaleRef.current = scale;
      lastPanRef.current = { ...translate };
      pinchStartDistRef.current = null;
    },
    onPanResponderTerminationRequest: () => false,
  })).current;

  // ── error handler + alt URL cycling ──────────────────────────────────────
  const handleError = (_e) => {
    setLastError(true);
    setIsBuffering(false);
    if (!manualUrl && alternates.length > 0 && altIndex < alternates.length - 1) {
      setTimeout(() => { setAltIndex(i => i + 1); setReloadCount(c => c + 1); }, 750);
    }
  };

  const reload = () => {
    setLastError(null);
    setIsBuffering(true);
    setReloadCount(c => c + 1);
  };

  // ── mark success ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!playbackUrlParam && !manualUrl) return;
    if (mode !== 'playback' && !manualUrl) return;
    const timer = setTimeout(() => {
      try {
        const u = getRtspUrl().split('?')[0];
        let pat = 'unknown';
        if (u.includes('/Streaming/tracks/')) pat = 'tracks';
        else if (u.includes('Playback=1')) pat = 'playflag';
        else if (u.includes('/ISAPI/Streaming/tracks/')) pat = 'isapi_tracks';
        else if (u.includes('/Streaming/Channels/')) pat = 'base';
        const m = u.match(/\/(tracks|Channels)\/([^?]+)$/i);
        markPlaybackSuccess(pat, m ? m[2] : cameraParam || channel).catch(() => {});
      } catch (_) {}
    }, 4000);
    return () => clearTimeout(timer);
  }, [altIndex, manualUrl, playbackUrlParam, mode, getRtspUrl, cameraParam, channel]);

  // ── auto-stop ─────────────────────────────────────────────────────────────
  const clearAutoStop = useCallback(() => {
    if (autoStopTimerRef.current) { clearTimeout(autoStopTimerRef.current); autoStopTimerRef.current = null; }
    setCountdownMs(null);
  }, []);

  useEffect(() => {
    clearAutoStop();
    setEndedByTimer(false);
    setScale(1); setTranslate({ x: 0, y: 0 });
  }, [manualUrl, altIndex, reloadCount, useTcp, networkCachingMs, clearAutoStop]);

  useEffect(() => {
    if (!autoStopEnabled || mode !== 'playback' || !expected) return;
    const dur = getExpectedDurationMs();
    if (dur <= 0) return;
    setCountdownMs(dur);
    autoStopTimerRef.current = setTimeout(() => {
      try { playerRef.current?.pause && playerRef.current.pause(); } catch (_) {}
      setIsPlaying(false); setEndedByTimer(true); setCountdownMs(null);
    }, dur);
    const tick = setInterval(() => setCountdownMs(p => p != null && p > 0 ? p - 1000 : null), 1000);
    return () => { clearAutoStop(); clearInterval(tick); };
  }, [autoStopEnabled, mode, expected, getExpectedDurationMs, clearAutoStop]);

  useEffect(() => () => clearAutoStop(), [clearAutoStop]);

  // ── load player config ────────────────────────────────────────────────────
  useEffect(() => {
    getPlayerConfig().then(setPlayerConfig).catch(() => {});
  }, []);

  // ── live stream keepalive ─────────────────────────────────────────────────
  useEffect(() => {
    if (mode !== 'live' || manualUrl) return;
    const t = setInterval(() => { if (playerRef.current && isPlaying) playerRef.current.reload?.(); }, 60000);
    return () => clearInterval(t);
  }, [mode, manualUrl, isPlaying]);

  // ── info label ────────────────────────────────────────────────────────────
  const infoLabel = (() => {
    const parts = [];
    if (cameraParam) parts.push(`Camera ${cameraParam}`);
    if (expected?.start_local_iso) {
      const d = new Date(expected.start_local_iso);
      parts.push(`${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
    }
    if (countdownMs != null) parts.push(`Remaining ${formatMs(countdownMs)}`);
    return parts.join('  |  ');
  })();

  return (
    <View style={s.root}>

      {/* ── top bar ── */}
      <View style={s.topBar}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={s.backBtn}>
          <Text style={s.backTxt}>{'<'}</Text>
        </TouchableOpacity>
        <Text style={s.topTitle} numberOfLines={1}>
          {manualUrl ? 'Manual' : mode === 'playback' ? 'Playback' : 'Live'}
        </Text>
        {endedByTimer && <Text style={s.endedBadge}>Ended</Text>}
      </View>

      {/* ── info strip ── */}
      {infoLabel !== '' && (
        <View style={s.infoStrip}>
          <Text style={s.infoTxt} numberOfLines={1}>{infoLabel}</Text>
        </View>
      )}

      {/* ── video ── */}
      <View style={s.videoWrapper} {...(hlsMode ? {} : panResponder.panHandlers)}>
        {hlsMode && hlsUrl ? (
          <WebView
            key={hlsUrl}
            source={{ uri: hlsUrl }}
            style={s.video}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            javaScriptEnabled
          />
        ) : (
          <View style={[s.transformer, { transform: [{ translateX: translate.x }, { translateY: translate.y }, { scale }] }]}>
            <VLCPlayer
              key={sanitizedUrl + reloadCount + (useTcp ? 'tcp' : 'udp') + altIndex}
              ref={playerRef}
              source={{ uri: getRtspUrl(), initType: 2 }}
              autoplay={isPlaying}
              style={s.video}
              autoAspectRatio
              resizeMode="contain"
              initType={2}
              videoTrackEnabled
              onBuffering={() => setIsBuffering(true)}
              onPlaying={() => { setIsBuffering(false); setLastError(null); setEndedByTimer(false); }}
              onPaused={() => setIsBuffering(false)}
              onStopped={() => setIsBuffering(false)}
              onProgress={(e) => {
                try {
                  const toMs = (v) => { const n = Number(v); return n < 10000 ? n * 1000 : n; };
                  const cur = toMs(e?.currentTime ?? e?.position ?? 0);
                  const dur = getExpectedDurationMs();
                  if (dur > 0) {
                    const rem = Math.max(0, dur - cur);
                    setCountdownMs(rem);
                    if (rem <= 250) {
                      try { playerRef.current?.pause?.(); } catch (_) {}
                      setIsPlaying(false); setEndedByTimer(true);
                    }
                  }
                } catch (_) {}
              }}
              onError={handleError}
              mediaOptions={mediaOptions}
            />
          </View>
        )}

        {/* buffering overlay */}
        {isBuffering && !lastError && (
          <View style={s.overlay}>
            <ActivityIndicator size="large" color="#fff" />
            <Text style={s.overlayTxt}>Connecting...</Text>
          </View>
        )}

        {/* error overlay */}
        {lastError && (
          <View style={s.overlay}>
            <Text style={s.errorTxt}>Stream error</Text>
            <TouchableOpacity style={s.reloadBtn} onPress={reload}>
              <Text style={s.reloadTxt}>Retry</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {/* ── controls ── */}
      <View style={s.controls}>
        <CtrlBtn label={isPlaying ? 'Pause' : 'Play'} onPress={() => {
          if (isPlaying) { try { playerRef.current?.pause?.(); } catch (_) {} setIsPlaying(false); }
          else { try { playerRef.current?.resume?.() || playerRef.current?.play?.(); } catch (_) {} setIsPlaying(true); }
        }} />
        <CtrlBtn label="Reload" onPress={reload} />
        <CtrlBtn label={useTcp ? 'UDP' : 'TCP'} onPress={() => setUseTcp(t => !t)} />
        <CtrlBtn label={networkCachingMs === 1500 ? 'Fast' : 'Stable'} onPress={() => setCaching(ms => ms === 1500 ? 300 : 1500)} />
        <CtrlBtn label="Zoom +" onPress={() => setScale(s => Math.min(4, s + 0.25))} />
        <CtrlBtn label="Zoom -" onPress={() => {
          setScale(s => { const n = Math.max(1, s - 0.25); if (n === 1) setTranslate({ x: 0, y: 0 }); return n; });
        }} />
        {alternates.length > 1 && !manualUrl && (
          <CtrlBtn label={`Alt ${altIndex + 1}/${alternates.length}`} onPress={() => {
            setAltIndex(i => (i + 1) % alternates.length); setReloadCount(c => c + 1);
          }} />
        )}
        {mode === 'playback' && expected && (
          <CtrlBtn
            label={`Auto-stop ${autoStopEnabled ? 'ON' : 'OFF'}`}
            active={autoStopEnabled}
            onPress={() => { setAutoStopEnabled(v => !v); if (autoStopEnabled) clearAutoStop(); }}
          />
        )}
        <CtrlBtn label="Manual" onPress={() => setManualOpen(o => !o)} />
      </View>

      {/* ── manual builder (collapsed by default) ── */}
      {manualOpen && (
        <ScrollView style={s.manualScroll} keyboardShouldPersistTaps="handled">
          <Text style={s.manualTitle}>Manual Playback Builder</Text>
          <Row label="IP" value={ip} onChangeText={setIp} />
          <Row label="Port" value={port} onChangeText={setPort} kbType="numeric" />
          <Row label="Date" value={mpDate} onChangeText={setMpDate} placeholder="YYYY-MM-DD" />
          <Row label="Camera" value={mpCam} onChangeText={setMpCam} kbType="numeric" />
          <Row label="Start" value={mpStart} onChangeText={setMpStart} placeholder="HH:MM" />
          <Row label="End" value={mpEnd} onChangeText={setMpEnd} placeholder="HH:MM" />
          <Row label="Ch Mode" value={mpChannelMode} onChangeText={setMpChannelMode} placeholder="auto|raw" />
          <Text style={s.rowLabel}>Pattern</Text>
          <TextInput style={[s.rowInput, { width: '94%' }]} value={mpPattern} onChangeText={setMpPattern} multiline />
          <View style={{ flexDirection: 'row', gap: 8, margin: 8 }}>
            <TouchableOpacity style={s.buildBtn} onPress={buildManual}>
              <Text style={s.buildBtnTxt}>Build & Play</Text>
            </TouchableOpacity>
            {manualUrl ? (
              <TouchableOpacity style={[s.buildBtn, { backgroundColor: '#555' }]}
                onPress={() => { setManualUrl(''); setReloadCount(c => c + 1); }}>
                <Text style={s.buildBtnTxt}>Clear</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {manualUrl ? <Text style={s.manualUrlTxt}>{manualUrl}</Text> : null}
        </ScrollView>
      )}

    </View>
  );
}

const CtrlBtn = ({ label, onPress, active }) => (
  <TouchableOpacity style={[s.ctrlBtn, active && s.ctrlBtnActive]} onPress={onPress}>
    <Text style={s.ctrlTxt}>{label}</Text>
  </TouchableOpacity>
);

const Row = ({ label, value, onChangeText, kbType, placeholder }) => (
  <View style={s.row}>
    <Text style={s.rowLabel}>{label}</Text>
    <TextInput
      style={s.rowInput}
      value={value}
      onChangeText={onChangeText}
      keyboardType={kbType || 'default'}
      placeholder={placeholder || ''}
      placeholderTextColor="#666"
    />
  </View>
);

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0d0d0d' },

  topBar: {
    flexDirection: 'row', alignItems: 'center',
    paddingTop: 44, paddingBottom: 10, paddingHorizontal: 14,
    backgroundColor: '#1a237e',
  },
  backBtn: { marginRight: 10, padding: 4 },
  backTxt: { color: '#fff', fontSize: 20, fontWeight: '700' },
  topTitle: { flex: 1, color: '#fff', fontSize: 16, fontWeight: '700' },
  endedBadge: {
    backgroundColor: '#c62828', color: '#fff',
    fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6,
  },

  infoStrip: { backgroundColor: '#1a1a2e', paddingVertical: 6, paddingHorizontal: 14 },
  infoTxt: { color: '#90caf9', fontSize: 12 },

  videoWrapper: {
    flex: 1, backgroundColor: '#000',
    justifyContent: 'center', alignItems: 'center', overflow: 'hidden',
  },
  transformer: { width: '100%', height: '100%' },
  video: { width: '100%', height: '100%' },

  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center', alignItems: 'center',
  },
  overlayTxt: { color: '#fff', marginTop: 12, fontSize: 14 },
  errorTxt: { color: '#ff5252', fontSize: 15, fontWeight: '600', marginBottom: 14 },
  reloadBtn: { backgroundColor: '#1a237e', borderRadius: 8, paddingHorizontal: 24, paddingVertical: 10 },
  reloadTxt: { color: '#fff', fontWeight: '700' },

  controls: {
    flexDirection: 'row', flexWrap: 'wrap', gap: 6,
    padding: 10, backgroundColor: '#111',
  },
  ctrlBtn: {
    backgroundColor: '#1e1e2e', borderRadius: 8,
    paddingHorizontal: 12, paddingVertical: 7,
  },
  ctrlBtnActive: { backgroundColor: '#1a237e' },
  ctrlTxt: { color: '#e0e0e0', fontSize: 12, fontWeight: '600' },

  manualScroll: { maxHeight: 280, backgroundColor: '#111', paddingHorizontal: 10 },
  manualTitle: { color: '#90caf9', fontWeight: '700', fontSize: 13, marginVertical: 8 },
  row: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  rowLabel: { color: '#9e9e9e', fontSize: 12, width: 64 },
  rowInput: {
    flex: 1, backgroundColor: '#1e1e2e', color: '#fff',
    borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5, fontSize: 12,
  },
  buildBtn: {
    backgroundColor: '#1a237e', borderRadius: 8,
    paddingHorizontal: 16, paddingVertical: 8,
  },
  buildBtnTxt: { color: '#fff', fontWeight: '700', fontSize: 13 },
  manualUrlTxt: { color: '#78909c', fontSize: 10, margin: 8, fontFamily: 'monospace' },
});
