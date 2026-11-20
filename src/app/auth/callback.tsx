/**
 * Ruta de callback OAuth.
 * Supabase redirige aquí tras el login de Google con los tokens en el hash:
 *   ahorratech://auth/callback#access_token=...&refresh_token=...
 *
 * Esta pantalla extrae los tokens, guarda la sesión y navega al inicio.
 */
import { useEffect, useRef } from 'react';
import { ActivityIndicator, Platform, View, StyleSheet } from 'react-native';
import { useLocalSearchParams, router } from 'expo-router';
import * as Linking from 'expo-linking';
import { SESSION_STORAGE_KEY } from '@/services/cloud/supabaseAuth';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

/** Guarda la sesión en el store correcto según plataforma. */
async function storeSession(raw: string) {
  if (Platform.OS === 'web') {
    await AsyncStorage.setItem(SESSION_STORAGE_KEY, raw);
  } else {
    await SecureStore.setItemAsync(SESSION_STORAGE_KEY, raw);
  }
}

function extractTokensFromUrl(url: string): {
  accessToken: string | null;
  refreshToken: string | null;
  expiresIn: string | null;
} {
  // Los tokens pueden venir en el hash (#) o en query params (?)
  const hashIdx = url.indexOf('#');
  const queryIdx = url.indexOf('?');
  const rawParams =
    hashIdx !== -1
      ? url.slice(hashIdx + 1)
      : queryIdx !== -1
        ? url.slice(queryIdx + 1)
        : '';
  const params = new URLSearchParams(rawParams);
  return {
    accessToken: params.get('access_token'),
    refreshToken: params.get('refresh_token'),
    expiresIn: params.get('expires_in'),
  };
}

export default function AuthCallbackScreen() {
  // Expo Router pasa el fragment como search params en algunos casos
  const params = useLocalSearchParams<{
    access_token?: string;
    refresh_token?: string;
    expires_in?: string;
    error?: string;
  }>();

  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;

    const process = async () => {
      handled.current = true;

      let accessToken = params.access_token ?? null;
      let refreshToken = params.refresh_token ?? null;
      let expiresIn = params.expires_in ?? null;

      // Si no vinieron como params, intenta leer la URL actual
      if (!accessToken) {
        try {
          const url = await Linking.getInitialURL();
          if (url) {
            const extracted = extractTokensFromUrl(url);
            accessToken = extracted.accessToken;
            refreshToken = extracted.refreshToken;
            expiresIn = extracted.expiresIn;
          }
        } catch {
          // ignora
        }
      }

      if (accessToken && refreshToken) {
        const expiresAt = Math.floor(Date.now() / 1000) + (expiresIn ? Number(expiresIn) : 3600);
        const session = {
          accessToken,
          refreshToken,
          expiresAt,
          userId: `google-${Date.now()}`,
          email: null,
        };
        await storeSession(JSON.stringify(session));
      }

      // Navega siempre al inicio (settings se enterará con readStoredSession)
      router.replace('/(tabs)/settings');
    };

    void process();
  }, [params]);

  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color="#0E7490" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#061423',
  },
});
