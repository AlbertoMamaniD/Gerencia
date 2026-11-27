import { View } from 'react-native';
import { AppText } from '@/components/ui';
import { makeStyles, radius, spacing } from '@/theme';

const STEPS = [
  'Toma la foto de frente y de cerca, con todos los dígitos y su separador visibles.',
  'Evita usar el flash si el vidrio refleja la luz.',
  'En medidores digitales, espera el total de kWh o el código 1.8.0.',
];

export function ScanSteps() {
  const styles = useStyles();
  return (
    <View style={styles.list} accessibilityRole="list">
      {STEPS.map((step, i) => (
        <View key={step} style={styles.item}>
          <View style={styles.number}>
            <AppText variant="caption" tone="primary">
              {i + 1}
            </AppText>
          </View>
          <AppText variant="small" tone="secondary" style={styles.text}>
            {step}
          </AppText>
        </View>
      ))}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  list: {
    gap: spacing.sm,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  number: {
    width: 24,
    height: 24,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.primarySoft,
  },
  text: {
    flex: 1,
  },
}));
