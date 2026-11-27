import { useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Screen } from '@/components/layout/Screen';
import { Banner, Button } from '@/components/ui';
import { completeGoogleSignIn } from '@/services/cloud/supabaseAuth';
import { useTheme } from '@/theme';

export default function AuthCallbackScreen() {
  const { code, error, error_code, '#': hash } = useLocalSearchParams<{
    code?: string;
    error?: string;
    error_code?: string;
    '#': string;
  }>();
  const [failure, setFailure] = useState<string | null>(null);
  const { colors } = useTheme();

  useEffect(() => {
    let active = true;
    const fragment = new URLSearchParams(hash ?? '');
    void completeGoogleSignIn({
      code,
      error: error ?? fragment.get('error') ?? undefined,
      errorCode: error_code ?? fragment.get('error_code') ?? undefined,
    }).then(() => {
      if (active) router.replace({ pathname: '/(tabs)/settings', params: { google: 'connected' } });
    }).catch((err: unknown) => {
      if (active) setFailure(err instanceof Error ? err.message : 'No se pudo conectar con Google.');
    });
    return () => { active = false; };
  }, [code, error, error_code, hash]);

  return (
    <Screen>
      {failure ? (
        <>
          <Banner tone="danger" title="Acceso con Google" message={failure} />
          <Button label="Volver a Ajustes" onPress={() => router.replace('/(tabs)/settings')} />
        </>
      ) : <ActivityIndicator accessibilityLabel="Conectando con Google" size="large" color={colors.primary} />}
    </Screen>
  );
}
