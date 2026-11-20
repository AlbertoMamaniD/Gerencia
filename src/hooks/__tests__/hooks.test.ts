import { act, renderHook } from '@testing-library/react-native';
import * as Notifications from 'expo-notifications';
import { AppState, AppStateStatus } from 'react-native';
import { createInitialPersistedState } from '@/store/migrations';
import { initialRuntimeState, useEnergyStore } from '@/store/useEnergyStore';
import { useAlertNotifications } from '../useAlertNotifications';
import { useDayRollover } from '../useDayRollover';
import { useMeterScan } from '../useMeterScan';

let appStateListener: ((s: AppStateStatus) => void) | null = null;
beforeEach(() => {
  jest.useFakeTimers();
  useEnergyStore.setState({ ...createInitialPersistedState(), ...initialRuntimeState, hasHydrated: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListener = listener as (s: AppStateStatus) => void;
    return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
  });
  (Notifications.scheduleNotificationAsync as jest.Mock).mockClear();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('useAlertNotifications', () => {
  it('notifica cada alerta nueva una sola vez', async () => {
    await renderHook(() => useAlertNotifications());
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();

    await act(async () => {
      useEnergyStore.setState({ ledger: { meterKWh: 50, cycleStartKWh: 0, daily: {} } });
      useEnergyStore.getState().updateBudget({ monthlyBudgetBs: 10 });
    });
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);

    // No se repite en la siguiente evaluación del mismo ciclo
    await act(async () => {
      useEnergyStore.getState().refreshAlerts();
    });
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
  });
});

describe('useAlertNotifications al reabrir la app', () => {
  it('el aviso de presupuesto no se repite en cada apertura dentro del mismo ciclo', async () => {
    useEnergyStore.setState({ ledger: { meterKWh: 50, cycleStartKWh: 0, daily: {} } });
    useEnergyStore.getState().refreshAlerts();
    const first = await renderHook(() => useAlertNotifications());
    await act(async () => useEnergyStore.getState().updateBudget({ monthlyBudgetBs: 10 }));
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    await first.unmount();

    // Simula un reinicio: se pierden las alertas en memoria, se conserva lo guardado.
    useEnergyStore.setState({ alerts: [] });
    await renderHook(() => useAlertNotifications());
    await act(async () => useEnergyStore.getState().refreshAlerts());
    expect(useEnergyStore.getState().alerts.length).toBeGreaterThan(0);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
  });
});

describe('useDayRollover', () => {
  it('actualiza "hoy" al pasar la medianoche aunque no lleguen lecturas', async () => {
    useEnergyStore.setState({ today: '2000-01-01' });
    await renderHook(() => useDayRollover());
    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(useEnergyStore.getState().today).not.toBe('2000-01-01');
  });

  it('también revisa al volver a la app', async () => {
    await renderHook(() => useDayRollover());
    useEnergyStore.setState({ today: '2000-01-01' });
    await act(async () => appStateListener?.('active'));
    expect(useEnergyStore.getState().today).not.toBe('2000-01-01');
  });
});

describe('useMeterScan', () => {
  it('confirmar dos veces seguidas calibra y guarda una sola vez', async () => {
    const { result } = await renderHook(() => useMeterScan());
    await act(async () => result.current.startManualEntry());
    await act(async () => {
      const first = result.current.confirm(500);
      const second = result.current.confirm(500);
      await Promise.all([first, second]);
    });
    expect(useEnergyStore.getState().captures).toHaveLength(1);
    expect(useEnergyStore.getState().ledger.meterKWh).toBe(500);
    expect(result.current.state.feedback?.title).toBe('Medidor calibrado');
  });
});
