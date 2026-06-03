import React, { useState, useCallback } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet,
  ActivityIndicator, Alert, RefreshControl,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from '@react-navigation/native';
import { getDevices, deleteDevice } from '../../util/apiClient';
import { logout } from '../../util/authClient';
import { registerPushToken } from '../../util/notifications';

const DEVICES_CACHE_KEY = 'cache:devices';

export default function DeviceListScreen({ navigation }) {
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [offline, setOffline] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    try {
      isRefresh ? setRefreshing(true) : setLoading(true);
      const data = await getDevices();
      setDevices(data);
      setOffline(false);
      AsyncStorage.setItem(DEVICES_CACHE_KEY, JSON.stringify(data)).catch(() => {});
      registerPushToken(); // no-op until Firebase is installed
    } catch (err) {
      if (err.message.includes('Session expired')) {
        navigation.reset({ index: 0, routes: [{ name: 'Login' }] });
        return;
      }
      // Network error - show stale cached list
      const cached = await AsyncStorage.getItem(DEVICES_CACHE_KEY).catch(() => null);
      if (cached) {
        setDevices(JSON.parse(cached));
        setOffline(true);
      } else {
        Alert.alert('Error', err.message);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [navigation]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const handleDelete = (device) => {
    Alert.alert('Remove device', `Remove "${device.name}"?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove', style: 'destructive', onPress: async () => {
          try {
            await deleteDevice(device.id);
            setDevices((prev) => prev.filter((d) => d.id !== device.id));
          } catch (err) {
            Alert.alert('Error', err.message);
          }
        },
      },
    ]);
  };

  const handleLogout = async () => {
    await logout();
    navigation.reset({ index: 0, routes: [{ name: 'Login' }] });
  };

  const handleSelectChannel = (device, channel) => {
    navigation.navigate('SpeechToText', { deviceId: device.id, channel });
  };

  if (loading) {
    return <View style={styles.center}><ActivityIndicator size="large" color="#1a237e" /></View>;
  }

  return (
    <View style={styles.container}>
      {offline && (
        <View style={styles.offlineBanner}>
          <Text style={styles.offlineText}>Offline - showing last known devices</Text>
        </View>
      )}
      <View style={styles.header}>
        <Text style={styles.heading}>My Devices</Text>
        <TouchableOpacity onPress={handleLogout}>
          <Text style={styles.logoutText}>Sign Out</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={devices}
        keyExtractor={(d) => d.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}
        ListEmptyComponent={
          <Text style={styles.empty}>No devices yet. Tap + to pair a DVR.</Text>
        }
        renderItem={({ item: device }) => (
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.deviceName}>{device.name}</Text>
                <View style={styles.statusRow}>
                  <View style={[styles.dot, device.online ? styles.dotOnline : styles.dotOffline]} />
                  <Text style={styles.statusText}>{device.online ? 'Online' : 'Offline'}</Text>
                  {device.dvr_model ? <Text style={styles.model}> - {device.dvr_model}</Text> : null}
                </View>
              </View>
              <TouchableOpacity onPress={() => handleDelete(device)} style={styles.deleteBtn}>
                <Text style={styles.deleteTxt}>Remove</Text>
              </TouchableOpacity>
            </View>

            {device.online && (
              <View style={styles.channels}>
                {/* Voice command button — always visible when online */}
                <TouchableOpacity
                  style={styles.voiceBtn}
                  onPress={() => navigation.navigate('SpeechToText', { deviceId: device.id })}
                >
                  <Text style={styles.voiceBtnText}>Voice Command</Text>
                </TouchableOpacity>

                {/* Individual channel buttons if the connector reported channels */}
                {(device.channels_json || []).length > 0 && (
                  <>
                    <Text style={styles.channelLabel}>Quick access:</Text>
                    <View style={styles.channelRow}>
                      {(device.channels_json || []).map((ch) => (
                        <TouchableOpacity
                          key={ch.number}
                          style={styles.channelBtn}
                          onPress={() => handleSelectChannel(device, ch.number)}
                        >
                          <Text style={styles.channelBtnText}>CH {ch.number}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </>
                )}
              </View>
            )}
          </View>
        )}
      />

      <TouchableOpacity style={styles.fab} onPress={() => navigation.navigate('QRPairing')}>
        <Text style={styles.fabText}>+</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f5f6fa' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    padding: 20, paddingTop: 52, backgroundColor: '#1a237e',
  },
  heading: { fontSize: 22, fontWeight: '700', color: '#fff' },
  logoutText: { color: '#90caf9', fontSize: 14 },
  empty: { textAlign: 'center', color: '#9e9e9e', marginTop: 60, fontSize: 15 },
  card: {
    backgroundColor: '#fff', margin: 12, marginBottom: 0,
    borderRadius: 12, padding: 16, elevation: 2,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start' },
  deviceName: { fontSize: 17, fontWeight: '600', color: '#212121' },
  statusRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  dot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
  dotOnline: { backgroundColor: '#4caf50' },
  dotOffline: { backgroundColor: '#bdbdbd' },
  statusText: { fontSize: 13, color: '#607d8b' },
  model: { fontSize: 13, color: '#9e9e9e' },
  deleteBtn: { paddingHorizontal: 10, paddingVertical: 4 },
  deleteTxt: { color: '#f44336', fontSize: 13 },
  channels: { marginTop: 12 },
  voiceBtn: {
    backgroundColor: '#1a237e', borderRadius: 8,
    paddingVertical: 10, alignItems: 'center', marginBottom: 10,
  },
  voiceBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  channelLabel: { fontSize: 12, color: '#9e9e9e', marginBottom: 6 },
  channelRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  channelBtn: {
    backgroundColor: '#e8eaf6', borderRadius: 8,
    paddingHorizontal: 14, paddingVertical: 6,
  },
  channelBtnText: { color: '#1a237e', fontWeight: '600', fontSize: 13 },
  offlineBanner: {
    backgroundColor: '#ff8f00', padding: 8, alignItems: 'center',
  },
  offlineText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  fab: {
    position: 'absolute', bottom: 28, right: 24,
    width: 56, height: 56, borderRadius: 28,
    backgroundColor: '#1a237e', justifyContent: 'center', alignItems: 'center', elevation: 6,
  },
  fabText: { color: '#fff', fontSize: 28, lineHeight: 30 },
});
