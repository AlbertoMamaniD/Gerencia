import { fireEvent, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import DashboardScreen from '@/app/(tabs)/index';
import LimitsScreen from '@/app/(tabs)/limits';
import ScannerScreen from '@/app/(tabs)/scanner';
import SettingsScreen from '@/app/(tabs)/settings';
import { createInitialPersistedState } from '@/store/migrations';
import { initialRuntimeState, useEnergyStore } from '@/store/useEnergyStore';
import { renderWithProviders } from '@/test-utils/render';

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ granted: false, canAskAgain: false })),
  requestMediaLibraryPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: null })),
}));

jest.mock('@/config/env', () => ({
  env: { geminiApiKey: '', supabaseUrl: '', supabaseAnonKey: '' },
  isOcrConfigured: () => false,
  isSupabaseConfigured: () => false,
  getSupabaseHost: () => null,
}));

beforeEach(() => {
  useEnergyStore.setState({ ...createInitialPersistedState(), ...initialRuntimeState, hasHydrated: true });
});

describe('Inicio', () => {
  it('muestra el resumen y las alertas activas', async () => {
    useEnergyStore.setState({ ledger: { meterKWh: 50, cycleStartKWh: 0, daily: {} } });
    useEnergyStore.getState().updateBudget({ monthlyBudgetBs: 10 });
    await renderWithProviders(<DashboardScreen />);
    expect(screen.getByText('Gasto del ciclo')).toBeOnTheScreen();
    expect(screen.getByText('Presupuesto agotado')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Cerrar aviso: Presupuesto agotado' }));
    expect(screen.queryByText('Presupuesto agotado')).toBeNull();
  });
});

describe('Presupuesto', () => {
  it('valida y guarda los límites', async () => {
    await renderWithProviders(<LimitsScreen />);
    const save = screen.getByTestId('save-limits');
    expect(save).toBeDisabled();

    await fireEvent.changeText(screen.getByTestId('budget-input'), '5');
    await fireEvent.press(screen.getByTestId('save-limits'));
    expect(screen.getByText('El presupuesto debe estar entre 10 Bs y 100000 Bs.')).toBeOnTheScreen();
    expect(useEnergyStore.getState().budget.monthlyBudgetBs).toBe(180);

    await fireEvent.press(screen.getByRole('radio', { name: '300 bolivianos' }));
    await fireEvent.press(screen.getByRole('radio', { name: '90%' }));
    await fireEvent.press(screen.getByTestId('save-limits'));

    expect(useEnergyStore.getState().budget).toMatchObject({ monthlyBudgetBs: 300, warningThresholdPct: 90 });
    expect(screen.getByText('Cambios guardados')).toBeOnTheScreen();
  });
});

describe('Escanear', () => {
  it('lectura manual: valida y calibra el medidor', async () => {
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByTestId('manual-entry'));
    await fireEvent.changeText(screen.getByTestId('reading-input'), 'abc');
    await fireEvent.press(screen.getByTestId('confirm-reading'));
    expect(screen.getByText('Ingresa la lectura con un número válido.')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByTestId('reading-input'), '12345,6');
    await fireEvent.press(screen.getByTestId('confirm-reading'));

    expect(await screen.findByText('Medidor calibrado')).toBeOnTheScreen();
    const state = useEnergyStore.getState();
    expect(state.ledger.meterKWh).toBeCloseTo(12345.6, 3);
    expect(state.captures[0]).toMatchObject({ detectedKWh: 12345.6, source: 'manual', cloudSynced: false });
    expect(screen.getByText('Ingresada a mano', { exact: false })).toBeOnTheScreen();
  });

  it('permiso de cámara denegado ofrece abrir ajustes', async () => {
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByTestId('take-photo'));
    expect(await screen.findByText('Permiso de cámara necesario')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Abrir ajustes del teléfono' })).toBeOnTheScreen();
  });

  it('descartar vuelve al estado inicial', async () => {
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByTestId('manual-entry'));
    await fireEvent.press(screen.getByRole('button', { name: 'Descartar' }));
    expect(screen.queryByTestId('reading-review')).toBeNull();
  });
});

describe('Ajustes', () => {
  it('cambia el tema y valida la tarifa con coma decimal', async () => {
    await renderWithProviders(<SettingsScreen />);
    await fireEvent.press(screen.getByRole('radio', { name: 'Oscuro' }));
    expect(useEnergyStore.getState().themePreference).toBe('dark');

    await fireEvent.changeText(screen.getByTestId('rate-input'), '0,92');
    await fireEvent.changeText(screen.getByTestId('cycle-day-input'), '40');
    await fireEvent.press(screen.getByTestId('save-tariff'));
    expect(screen.getByText('El día de inicio debe estar entre 1 y 28.')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByTestId('cycle-day-input'), '15');
    await fireEvent.press(screen.getByTestId('save-tariff'));
    expect(useEnergyStore.getState().budget).toMatchObject({ ratePerKWh: 0.92, billingCycleStartDay: 15 });
    expect(screen.getByText('Tarifa y ciclo guardados.')).toBeOnTheScreen();
  });

  it('muestra la opción de respaldar cuenta y abre el formulario', async () => {
    await renderWithProviders(<SettingsScreen />);
    expect(screen.getByText('¿Quieres respaldar tu cuenta entre varios dispositivos?')).toBeOnTheScreen();
    expect(screen.getByTestId('google-signin-btn')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('open-auth-btn'));
    expect(screen.getByTestId('auth-email-input')).toBeOnTheScreen();
    expect(screen.getByTestId('auth-password-input')).toBeOnTheScreen();
  });

  it('reiniciar el ciclo pide confirmación', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert');
    await renderWithProviders(<SettingsScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Reiniciar ciclo de facturación' }));
    const buttons = alertSpy.mock.calls.at(-1)?.[2] ?? [];
    buttons.find((b) => b.text === 'Reiniciar')?.onPress?.();
    const { ledger } = useEnergyStore.getState();
    expect(ledger.meterKWh - ledger.cycleStartKWh).toBe(0);
  });
});
