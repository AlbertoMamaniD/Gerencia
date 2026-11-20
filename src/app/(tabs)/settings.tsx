import { useState } from 'react';
import { Alert, View } from 'react-native';
import Constants from 'expo-constants';
import { Screen } from '@/components/layout/Screen';
import { ScreenHeader } from '@/components/layout/ScreenHeader';
import {
  AppText,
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

  const budget = useEnergyStore((s) => s.budget);
  const themePreference = useEnergyStore((s) => s.themePreference);
  const updateBudget = useEnergyStore((s) => s.updateBudget);
  const setThemePreference = useEnergyStore((s) => s.setThemePreference);
  const resetCycle = useEnergyStore((s) => s.resetCycle);

  const [rateText, setRateText] = useState(toInputValue(budget.ratePerKWh));
  const [dayText, setDayText] = useState(String(budget.billingCycleStartDay));
  const [showTariffErrors, setShowTariffErrors] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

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
}));
