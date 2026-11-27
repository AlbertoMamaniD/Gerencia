import { useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Screen } from '@/components/layout/Screen';
import { Banner, Button } from '@/components/ui';
import { CloudAuthError, completeGoogleSignIn } from '@/services/cloud/supabaseAuth';
import { useTheme } from '@/theme';

export default function AuthCallbackScreen() {
  const { code, error, error_code, error_description, '#': hash } = useLocalSearchParams<{
    code?: string;
    error?: string;
    error_code?: string;
    error_description?: string;
    '#': string;
  }>();
  const [failure, setFailure] = useState<{ message: string; retryable: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const { colors } = useTheme();

  useEffect(() => {
    let active = true;
    const fragment = new URLSearchParams(hash ?? '');
    void completeGoogleSignIn({
      code,
      error: error ?? fragment.get('error') ?? undefined,
      errorCode: error_code ?? fragment.get('error_code') ?? undefined,
      errorDescription: error_description ?? fragment.get('error_description') ?? undefined,
    }).then(() => {
      if (active) router.replace({ pathname: '/(tabs)/settings', params: { google: 'connected' } });
    }).catch((err: unknown) => {
      if (active) setFailure({
        message: err instanceof Error ? err.message : 'No se pudo conectar con Google.',
        retryable: err instanceof CloudAuthError && (err.code === 'network' || err.code === 'temporary'),
      });
    });
    return () => { active = false; };
  }, [code, error, error_code, error_description, hash, retry]);

  return (
    <Screen>
      {failure ? (
        <>
          <Banner tone="danger" title="Acceso con Google" message={failure.message} />
          {failure.retryable ? (
            <Button label="Reintentar conexión" onPress={() => { setFailure(null); setRetry(value => value + 1); }} />
          ) : null}
          <Button label="Volver a Ajustes" onPress={() => router.replace('/(tabs)/settings')} />
        </>
      ) : <ActivityIndicator accessibilityLabel="Conectando con Google" size="large" color={colors.primary} />}
    </Screen>
  );
}
