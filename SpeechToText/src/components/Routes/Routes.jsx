import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

import { isLoggedIn } from '../../util/authClient';

import LoginScreen from '../../pages/auth/LoginScreen';
import RegisterScreen from '../../pages/auth/RegisterScreen';
import DeviceListScreen from '../../pages/devices/DeviceListScreen';
import QRPairingScreen from '../../pages/devices/QRPairingScreen';
import SpeechToText from '../../pages/StT/SpeechToText';
import DVRScreen from '../../pages/cctv/cctvView';

const Stack = createNativeStackNavigator();

export default function Routes() {
  const [initialRoute, setInitialRoute] = useState(null);

  useEffect(() => {
    isLoggedIn().then((loggedIn) =>
      setInitialRoute(loggedIn ? 'DeviceList' : 'Login'),
    );
  }, []);

  if (!initialRoute) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
        <ActivityIndicator size="large" color="#1a237e" />
      </View>
    );
  }

  return (
    <NavigationContainer>
      <Stack.Navigator initialRouteName={initialRoute} screenOptions={{ headerShown: false }}>
        {/* ── Auth stack ───────────────────────────────────────────────── */}
        <Stack.Screen name="Login" component={LoginScreen} />
        <Stack.Screen name="Register" component={RegisterScreen} />

        {/* ── Main app stack ───────────────────────────────────────────── */}
        <Stack.Screen name="DeviceList" component={DeviceListScreen} />
        <Stack.Screen
          name="QRPairing"
          component={QRPairingScreen}
          options={{ headerShown: true, title: 'Add DVR' }}
        />
        <Stack.Screen
          name="SpeechToText"
          component={SpeechToText}
        />
        <Stack.Screen
          name="CCTV"
          component={DVRScreen}
          options={{ headerShown: true, title: 'Playback' }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
