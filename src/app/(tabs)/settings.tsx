import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, View } from 'react-native';
import Constants from 'expo-constants';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Screen } from '@/components/layout/Screen';
import { ScreenHeader } from '@/components/layout/ScreenHeader';
import {
  AppText,
  Badge,
  Banner,
  Button,
  Card,
  Chip,
  IconCircle,
  SectionHeader,
  SegmentedControl,
  TextField,
} from '@/components/ui';
import { validateCycleStartDay, validateRate } from '@/domain/validation';
import {
  CloudAuthError,
  readStoredSession,
  signInWithEmail,
  signInWithGoogle,
  signOutCloudSession,
  signUpWithEmail,
} from '@/services/cloud/supabaseAuth';
import { fetchHouseholdSettingsFromCloud } from '@/services/cloud/cloudSync';
import { notify, vibrate } from '@/services/notifications';
import { useEnergyStore } from '@/store/useEnergyStore';
import { toInputValue } from '@/utils/formatters';
import { makeStyles, radius, spacing, ThemePreference, useTheme, withAlpha } from '@/theme';

const TARIFF_PRESETS = [
  { rate: 0.85, label: 'Casa (Bs 0,85)', fullLabel: 'Casa o departamento estándar' },
  { rate: 0.65, label: 'Dignidad (Bs 0,65)', fullLabel: 'Tarifa Dignidad con subsidio' },
  { rate: 1.05, label: 'Negocio (Bs 1,05)', fullLabel: 'Tienda o comercio' },
];

export default function SettingsScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const { google } = useLocalSearchParams<{ google?: string }>();

  const budget = useEnergyStore((s) => s.budget);
  const themePreference = useEnergyStore((s) => s.themePreference);
  const updateBudget = useEnergyStore((s) => s.updateBudget);
  const setThemePreference = useEnergyStore((s) => s.setThemePreference);
  const resetCycle = useEnergyStore((s) => s.resetCycle);
  const syncCloudSettings = useEnergyStore((s) => s.syncCloudSettings);

  const [rateText, setRateText] = useState(toInputValue(budget.ratePerKWh));
  const [dayText, setDayText] = useState(String(budget.billingCycleStartDay));
  const [showTariffErrors, setShowTariffErrors] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Estado de sincronización en la nube / multidispositivo
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [showAuthForm, setShowAuthForm] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const refreshSession = useCallback(() => {
    void readStoredSession().then((session) => {
      setUserEmail(session?.email ?? null);
      if (session?.email) setShowAuthForm(false);
    });
  }, []);

  useEffect(() => {
    refreshSession();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refreshSession();
      }
    });
    return () => sub.remove();
  }, [refreshSession]);

  useFocusEffect(
    useCallback(() => {
      refreshSession();
    }, [refreshSession])
  );

  useEffect(() => {
    if (google !== 'connected') return;
    router.setParams({ google: undefined });
    void readStoredSession().then(async (session) => {
      if (!session?.email) return;
      setUserEmail(session.email);
      setShowAuthForm(false);
      setAuthError(null);
      setMessage('Sesión iniciada con Google.');

      const cloud = await fetchHouseholdSettingsFromCloud({ getSession: async () => session });
      const current = await readStoredSession();
      if (cloud && current?.userId === session.userId) {
        updateBudget({
          monthlyBudgetBs: cloud.monthlyBudgetBs,
          ratePerKWh: cloud.ratePerKWh,
          billingCycleStartDay: cloud.billingCycleStartDay,
        }, { syncToCloud: false });
        setRateText(toInputValue(cloud.ratePerKWh));
        setDayText(String(cloud.billingCycleStartDay));
      }
    });
  }, [google, updateBudget]);

  const rateResult = validateRate(rateText);
  const dayResult = validateCycleStartDay(dayText);

  const flash = (text: string) => {
    vibrate('success');
    setMessage(text);
  };

  const saveTariff = () => {
    setShowTariffErrors(true);
    if (!rateResult.ok || !dayResult.ok) return;
    updateBudget({ ratePerKWh: rateResult.value, billingCycleStartDay: dayResult.value });
    setShowTariffErrors(false);
    flash('Tarifa y ciclo guardados.');
  };

  const handleGoogleSignIn = async () => {
    setAuthLoading(true);
    setAuthError(null);
    try {
      const session = await signInWithGoogle();
      if (session) {
        setUserEmail(session.email ?? null);
        router.setParams({ google: 'connected' });
      }
    } catch (err) {
      if (err instanceof CloudAuthError && err.code === 'cancelled') return;
      setAuthError(err instanceof Error ? err.message : 'Error al conectar con Google.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleAuthSubmit = async () => {
    setAuthLoading(true);
    setAuthError(null);
    try {
      if (authMode === 'login') {
        const session = await signInWithEmail(authEmail, authPassword);
        setUserEmail(session.email ?? authEmail.trim().toLowerCase());
        flash('Sesión iniciada. Tu medidor está sincronizado.');
      } else {
        const session = await signUpWithEmail(authEmail, authPassword);
        setUserEmail(session.email ?? authEmail.trim().toLowerCase());
        flash('Cuenta creada y sincronizada con éxito.');
      }
      setShowAuthForm(false);
      setAuthPassword('');

      // Sincroniza configuraciones con la nube
      void syncCloudSettings();
      const cloud = await fetchHouseholdSettingsFromCloud();
      if (cloud) {
        updateBudget({
          monthlyBudgetBs: cloud.monthlyBudgetBs,
          ratePerKWh: cloud.ratePerKWh,
          billingCycleStartDay: cloud.billingCycleStartDay,
        });
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Error al autenticar.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = () => {
    Alert.alert(
      'Cerrar sesión',
      '¿Deseas desvincular tu cuenta de este celular? Los datos continuarán guardados en este teléfono de forma local.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Cerrar sesión',
          style: 'destructive',
          onPress: async () => {
            await signOutCloudSession();
            setUserEmail(null);
            flash('Sesión cerrada.');
          },
        },
      ]
    );
  };

  const confirmResetCycle = () => {
    Alert.alert(
      'Reiniciar ciclo de facturación',
      '¿Quieres reiniciar el contador de consumo a cero para empezar un nuevo ciclo?',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Reiniciar',
          style: 'destructive',
          onPress: () => {
            resetCycle();
            flash('Ciclo reiniciado.');
          },
        },
      ]
    );
  };

  const sendTest = async () => {
    const sent = await notify('Prueba de AhorraTech', 'Las alertas de consumo están funcionando.', 'info');
    setMessage(sent ? 'Notificación enviada.' : 'No se pudo enviar. Revisa el permiso de notificaciones.');
  };

  const version = Constants.expoConfig?.version ?? '—';

  return (
    <Screen
      testID="settings-screen"
      header={<ScreenHeader title="Ajustes" subtitle="Tarifa de SETAR y preferencias" />}
    >
      {message ? <Banner tone="success" title={message} onDismiss={() => setMessage(null)} /> : null}

      <Card style={styles.card}>
        <SectionHeader title="Apariencia" />
        <SegmentedControl<ThemePreference>
          accessibilityLabel="Tema de la aplicación"
          value={themePreference}
          onChange={setThemePreference}
          options={[
            { value: 'system', label: 'Sistema', icon: 'theme-light-dark' },
            { value: 'light', label: 'Claro', icon: 'white-balance-sunny' },
            { value: 'dark', label: 'Oscuro', icon: 'weather-night' },
          ]}
        />
      </Card>

      <Card style={styles.card}>
        <SectionHeader
          title="Sincronización en la nube"
          description="Respalda tus lecturas y sincroniza tu cuenta entre varios dispositivos."
        />

        {userEmail ? (
          <View style={styles.syncBox}>
            <View style={styles.syncStatusRow}>
              <IconCircle
                name="account-check-outline"
                color={colors.success}
                background={withAlpha(colors.success, 0.15)}
                size={38}
              />
              <View style={styles.syncStatusText}>
                <View style={styles.syncHeaderRow}>
                  <AppText variant="bodyStrong">Cuenta vinculada</AppText>
                  <Badge label="En línea" tone="success" />
                </View>
                <AppText variant="small" tone="secondary">
                  {userEmail}
                </AppText>
                <AppText variant="caption" tone="muted">
                  Tus lecturas y metas se sincronizan automáticamente.
                </AppText>
              </View>
            </View>
            <Button
              label="Cerrar sesión"
              variant="secondary"
              icon="logout"
              onPress={handleSignOut}
              testID="sign-out-btn"
            />
          </View>
        ) : (
          <View style={styles.group}>
            <View style={styles.helpBox}>
              <IconCircle
                name="cloud-sync-outline"
                color={colors.primary}
                background={withAlpha(colors.primary, 0.15)}
                size={38}
              />
              <View style={styles.helpBoxText}>
                <AppText variant="bodyStrong">¿Quieres respaldar tu cuenta entre varios dispositivos?</AppText>
                <AppText variant="small" tone="secondary">
                  Inicia sesión en 1 toque con Google para no perder tus lecturas y sincronizar tu medidor con tu familia.
                </AppText>
              </View>
            </View>

            <Button
              label="Continuar con Google"
              icon="google"
              variant="primary"
              onPress={() => void handleGoogleSignIn()}
              loading={authLoading}
              disabled={authLoading}
              testID="google-signin-btn"
            />
            {authError ? (
              <Banner tone="danger" title={authError} onDismiss={() => setAuthError(null)} />
            ) : null}

            {!showAuthForm ? (
              <Button
                label="O usar correo y contraseña"
                variant="ghost"
                icon="email-outline"
                onPress={() => setShowAuthForm(true)}
                testID="open-auth-btn"
              />
            ) : (
              <View style={styles.authForm}>
                <SegmentedControl<'login' | 'signup'>
                  accessibilityLabel="Modo de autenticación"
                  value={authMode}
                  onChange={setAuthMode}
                  options={[
                    { value: 'login', label: 'Iniciar sesión' },
                    { value: 'signup', label: 'Crear cuenta' },
                  ]}
                />

                <TextField
                  label="Correo electrónico"
                  placeholder="ejemplo@correo.com"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                  value={authEmail}
                  onChangeText={setAuthEmail}
                  testID="auth-email-input"
                />

                <TextField
                  label="Contraseña"
                  placeholder="••••••••"
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={authPassword}
                  onChangeText={setAuthPassword}
                  helperText={authMode === 'signup' ? 'Mínimo 6 caracteres.' : undefined}
                  testID="auth-password-input"
                />

                <View style={styles.authButtonsRow}>
                  <Button
                    label={authMode === 'login' ? 'Entrar y sincronizar' : 'Crear y sincronizar'}
                    variant="primary"
                    icon={authMode === 'login' ? 'login' : 'account-plus-outline'}
                    onPress={() => void handleAuthSubmit()}
                    loading={authLoading}
                    disabled={!authEmail.trim() || authPassword.length < 6 || authLoading}
                    style={styles.flexButton}
                    testID="submit-auth-btn"
                  />
                  <Button
                    label="Cancelar"
                    variant="ghost"
                    onPress={() => {
                      setShowAuthForm(false);
                      setAuthError(null);
                    }}
                  />
                </View>
              </View>
            )}
          </View>
        )}
      </Card>

      <Card style={styles.card}>
        <SectionHeader
          title="Tarifa de SETAR y facturación"
          description="Configura el costo del kWh y el día en que renueva tu factura mensual."
        />

        <View style={styles.helpBox}>
          <IconCircle
            name="lightbulb-on-outline"
            color={colors.primary}
            background={withAlpha(colors.primary, 0.15)}
            size={36}
          />
          <View style={styles.helpBoxText}>
            <AppText variant="bodyStrong">Tarifa residencial en Tarija</AppText>
            <AppText variant="small" tone="secondary">
              El 90% de los hogares pagan la tarifa estándar de Bs 0,85 por kWh. Para consumos menores a 70 kWh (~Bs 50), SETAR aplica Tarifa Dignidad (Bs 0,65).
            </AppText>
          </View>
        </View>

        <View style={styles.sectionBlock}>
          <AppText variant="caption" tone="muted">
            Tarifas sugeridas de SETAR
          </AppText>
          <View style={styles.chipsRow} accessibilityRole="radiogroup" accessibilityLabel="Tarifas sugeridas de SETAR">
            {TARIFF_PRESETS.map((preset) => (
              <Chip
                key={preset.rate}
                label={preset.label}
                accessibilityLabel={preset.fullLabel}
                selected={rateResult.ok && rateResult.value === preset.rate}
                onPress={() => {
                  setRateText(toInputValue(preset.rate));
                  setShowTariffErrors(false);
                }}
              />
            ))}
          </View>
          <TextField
            label="Tarifa por kWh"
            prefix="Bs"
            suffix="/ kWh"
            keyboardType="decimal-pad"
            inputMode="decimal"
            value={rateText}
            onChangeText={setRateText}
            error={showTariffErrors && !rateResult.ok ? rateResult.error : null}
            testID="rate-input"
          />
        </View>

        <View style={styles.divider} />

        <View style={styles.sectionBlock}>
          <TextField
            label="Día de inicio del ciclo"
            suffix="de cada mes"
            keyboardType="number-pad"
            inputMode="numeric"
            maxLength={2}
            value={dayText}
            onChangeText={setDayText}
            error={showTariffErrors && !dayResult.ok ? dayResult.error : null}
            helperText="La mayoría de hogares usa el día 1. Puedes ajustarlo según tu aviso de SETAR (1 al 28)."
            testID="cycle-day-input"
          />
        </View>

        <Button
          label="Guardar tarifa"
          variant="secondary"
          icon="content-save-outline"
          onPress={saveTariff}
          disabled={
            rateResult.ok &&
            dayResult.ok &&
            rateResult.value === budget.ratePerKWh &&
            dayResult.value === budget.billingCycleStartDay
          }
          testID="save-tariff"
        />
      </Card>

      <Card style={styles.card}>
        <SectionHeader title="Acciones" />
        <Button label="Probar notificación" variant="secondary" icon="bell-outline" onPress={() => void sendTest()} />
        <Button label="Reiniciar ciclo de facturación" variant="danger" icon="restart" onPress={confirmResetCycle} />
      </Card>

      <AppText variant="caption" tone="muted" align="center">
        AhorraTech v{version}
      </AppText>
    </Screen>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  card: {
    gap: spacing.xl,
  },
  group: {
    gap: spacing.md,
  },
  sectionBlock: {
    gap: spacing.md,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  divider: {
    height: 1,
    backgroundColor: withAlpha(colors.border, 0.6),
    marginVertical: spacing.xxs,
  },
  helpBox: {
    flexDirection: 'row',
    gap: spacing.md,
    alignItems: 'center',
    backgroundColor: withAlpha(colors.primary, 0.08),
    borderWidth: 1,
    borderColor: withAlpha(colors.primary, 0.22),
    padding: spacing.lg,
    borderRadius: radius.md,
  },
  helpBoxText: {
    flex: 1,
    gap: spacing.xxs,
  },
  syncBox: {
    gap: spacing.md,
  },
  syncStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: withAlpha(colors.success, 0.08),
    borderWidth: 1,
    borderColor: withAlpha(colors.success, 0.22),
    padding: spacing.md,
    borderRadius: radius.md,
  },
  syncStatusText: {
    flex: 1,
    gap: spacing.xxs,
  },
  syncHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  authForm: {
    gap: spacing.md,
    marginTop: spacing.xs,
  },
  authButtonsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    alignItems: 'center',
  },
  flexButton: {
    flex: 1,
  },
}));
