import AsyncStorage from '@react-native-async-storage/async-storage';
import { createInitialPersistedState, migratePersistedState, STORE_VERSION } from '../migrations';
import { flushStorage, throttledStorage } from '../throttledStorage';
import { initialRuntimeState, STORAGE_KEY, useEnergyStore } from '../useEnergyStore';

beforeEach(async () => {
  useEnergyStore.setState({ ...createInitialPersistedState(), ...initialRuntimeState, hasHydrated: true });
  await AsyncStorage.clear();
});

describe('useEnergyStore', () => {
  it('alerta de presupuesto al cambiar el límite', () => {
    useEnergyStore.setState({ ledger: { meterKWh: 50, cycleStartKWh: 0, daily: {} } });
    useEnergyStore.getState().updateBudget({ monthlyBudgetBs: 10 });
    expect(useEnergyStore.getState().alerts.map((a) => a.type)).toContain('budget_exceeded');
    useEnergyStore.getState().resetCycle();
    expect(useEnergyStore.getState().alerts).toHaveLength(0);
  });

  it('descartar una alerta la retira', () => {
    useEnergyStore.setState({ ledger: { meterKWh: 50, cycleStartKWh: 0, daily: {} } });
    useEnergyStore.getState().updateBudget({ monthlyBudgetBs: 10 });
    const id = useEnergyStore.getState().alerts[0].id;
    useEnergyStore.getState().dismissAlert(id);
    expect(useEnergyStore.getState().alerts).toHaveLength(0);
  });

  it('calibrar medidor actualiza lectura y conserva libro', () => {
    const store = useEnergyStore.getState();
    store.resetCycle();
    store.calibrateMeter(12345.6);
    expect(useEnergyStore.getState().ledger.meterKWh).toBeCloseTo(12345.6, 4);

    store.calibrateMeter(12350.0);
    expect(useEnergyStore.getState().ledger.meterKWh).toBeCloseTo(12350.0, 4);
    expect(useEnergyStore.getState().ledger.meterKWh - useEnergyStore.getState().ledger.cycleStartKWh).toBeCloseTo(4.4, 4);
  });

  it('capturas limitadas a máximo 50', () => {
    const store = useEnergyStore.getState();
    for (let i = 0; i < 55; i++) {
      store.addCapture({
        id: String(i),
        imageUri: null,
        detectedKWh: i,
        costBs: 0,
        timestamp: i,
        meterSerial: null,
        confidence: null,
        source: 'manual',
        cloudSynced: false,
      });
    }
    expect(useEnergyStore.getState().captures).toHaveLength(50);
    expect(useEnergyStore.getState().captures[0].id).toBe('54');
  });

  it('los cambios del usuario se guardan en disco de inmediato', async () => {
    useEnergyStore.getState().setThemePreference('dark');
    await flushStorage();
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    expect(JSON.parse(raw ?? '{}')).toMatchObject({ state: { themePreference: 'dark' }, version: STORE_VERSION });
  });
});

describe('throttledStorage', () => {
  it('agrupa escrituras y lee el valor pendiente', async () => {
    jest.useFakeTimers();
    throttledStorage.setItem('k', '1');
    throttledStorage.setItem('k', '2');
    expect(await throttledStorage.getItem('k')).toBe('2');
    expect(await AsyncStorage.getItem('k')).toBeNull();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    await flushStorage();
    expect(await AsyncStorage.getItem('k')).toBe('2');
    await throttledStorage.removeItem('k');
    expect(await AsyncStorage.getItem('k')).toBeNull();
  });
});

describe('migratePersistedState', () => {
  const now = new Date(2026, 9, 31);

  it('migra el formato de la v1.0 conservando presupuesto y capturas, descartando conexión IoT', () => {
    const legacy = {
      budgetConfig: { ratePerKWh: 0.9, monthlyBudgetBs: 250, billingCycleStartDay: 15, warningThresholdPct: 75 },
      connection: { mode: 'hardware', ipAddress: '192.168.1.50', pollingIntervalMs: 2000 },
      meterCaptures: [
        { id: 'c1', imageUri: 'https://x/p.jpg', detectedKWh: 100, costBs: 85, timestamp: 1, meterSerial: 'A', confidence: 99 },
        { bad: true },
      ],
    };
    const s = migratePersistedState(legacy, 0, now);
    expect(s.budget).toMatchObject({ ratePerKWh: 0.9, monthlyBudgetBs: 250, billingCycleStartDay: 15, warningThresholdPct: 75 });
    expect(s.captures).toHaveLength(1);
    expect(s.captures[0].id).toBe('c1');
    expect((s as unknown as Record<string, unknown>).connection).toBeUndefined();
  });
});
