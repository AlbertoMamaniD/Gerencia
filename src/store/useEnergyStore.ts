/**
 * Store global (Zustand).
 * - Persistente (AsyncStorage con escritura agrupada): presupuesto,
 *   libro del medidor, capturas y tema.
 * - Volátil (RAM): alertas y fecha local.
 */

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { alertsEqual, evaluateAlertConditions, reconcileAlerts } from '@/domain/alerts';
import { calculateFinancialProjection, getBillingCycle } from '@/domain/billing';
import {
  calibrateLedger,
  getCycleEnergyKWh,
  resetLedgerCycle,
  toLocalDateKey,
} from '@/domain/meter';
import {
  ActiveAlert,
  AlertType,
  BudgetConfig,
  MeterCaptureRecord,
} from '@/domain/types';
import type { ThemePreference } from '@/theme/ThemeProvider';
import {
  createInitialPersistedState,
  MAX_CAPTURES,
  migratePersistedState,
  PersistedState,
  STORE_VERSION,
} from './migrations';
import { flushStorage, throttledStorage } from './throttledStorage';
import {
  CloudSyncResult,
  fetchHouseholdSettingsFromCloud,
  syncHouseholdSettingsToCloud,
} from '@/services/cloud/cloudSync';

export const STORAGE_KEY = 'ahorratech-storage-v2';

interface RuntimeState {
  alerts: ActiveAlert[];
  /** Fecha local (YYYY-MM-DD) de la última evaluación; cambia a medianoche. */
  today: string;
  hasHydrated: boolean;
}

interface Actions {
  updateBudget: (changes: Partial<BudgetConfig>, options?: { syncToCloud?: boolean }) => void;
  setThemePreference: (preference: ThemePreference) => void;
  calibrateMeter: (meterReadingKWh: number) => void;
  addCapture: (capture: MeterCaptureRecord) => void;
  dismissAlert: (id: string) => void;
  resetCycle: () => void;
  refreshAlerts: (now?: number) => void;
  markAlertNotified: (type: AlertType, at: number) => void;
  syncCloudSettings: () => Promise<CloudSyncResult>;
}

export type EnergyState = PersistedState & RuntimeState & Actions;

export const initialRuntimeState: RuntimeState = {
  alerts: [],
  today: toLocalDateKey(new Date()),
  hasHydrated: false,
};

type Evaluation = Pick<EnergyState, 'ledger' | 'cycleKey' | 'alerts' | 'dismissedAlertTypes' | 'today'>;

/**
 * Evalúa el estado en el instante `now`:
 * 1. Si empezó un nuevo ciclo de facturación, reinicia el consumo del ciclo automáticamente.
 * 2. Recalcula las alertas de presupuesto.
 */
function evaluate(state: EnergyState, now: number): Evaluation {
  const date = new Date(now);
  const cycleKey = toLocalDateKey(getBillingCycle(date, state.budget.billingCycleStartDay).start);

  let ledger = state.ledger;
  let dismissed = state.dismissedAlertTypes;
  let currentKey = state.cycleKey;
  if (currentKey === null) {
    currentKey = cycleKey;
  } else if (cycleKey > currentKey) {
    ledger = resetLedgerCycle(ledger);
    dismissed = [];
    currentKey = cycleKey;
  }

  const projection = calculateFinancialProjection({
    cycleEnergyKWh: getCycleEnergyKWh(ledger),
    ratePerKWh: state.budget.ratePerKWh,
    monthlyBudgetBs: state.budget.monthlyBudgetBs,
    cycleStartDay: state.budget.billingCycleStartDay,
    warningThresholdPct: state.budget.warningThresholdPct,
    referenceDate: date,
  });
  const conditions = evaluateAlertConditions({
    consumedPct: projection.budgetConsumedPct,
    warningThresholdPct: state.budget.warningThresholdPct,
    monthlyBudgetBs: state.budget.monthlyBudgetBs,
  });
  const result = reconcileAlerts(state.alerts, conditions, dismissed, now);
  const sameDismissed =
    result.dismissed.length === state.dismissedAlertTypes.length &&
    result.dismissed.every((t) => state.dismissedAlertTypes.includes(t));

  return {
    ledger,
    cycleKey: currentKey,
    alerts: alertsEqual(result.alerts, state.alerts) ? state.alerts : result.alerts,
    dismissedAlertTypes: sameDismissed ? state.dismissedAlertTypes : result.dismissed,
    today: toLocalDateKey(date),
  };
}

export const useEnergyStore = create<EnergyState>()(
  persist(
    (set, get) => {
      /** Cambios hechos por el usuario: se guardan a disco de inmediato (sin esperar el agrupado). */
      const commit = (partial: Partial<EnergyState>) => {
        set(partial);
        void flushStorage();
      };
      const setAndRefresh = (partial: Partial<EnergyState>) => {
        commit(partial);
        get().refreshAlerts();
      };

      const pushSettings = (budget: BudgetConfig, lastKWh: number) => {
        void syncHouseholdSettingsToCloud({
          monthlyBudgetBs: budget.monthlyBudgetBs,
          ratePerKWh: budget.ratePerKWh,
          billingCycleStartDay: budget.billingCycleStartDay,
          lastMeterKWh: lastKWh,
        });
      };

      return {
        ...createInitialPersistedState(),
        ...initialRuntimeState,

        updateBudget: (changes, { syncToCloud = true } = {}) => {
          const state = get();
          const budget = { ...state.budget, ...changes };
          // Cambiar el día de inicio no debe borrar el consumo ya medido: solo se re-ancla el ciclo.
          const cycleKey =
            budget.billingCycleStartDay !== state.budget.billingCycleStartDay
              ? toLocalDateKey(getBillingCycle(new Date(), budget.billingCycleStartDay).start)
              : state.cycleKey;
          setAndRefresh({ budget, cycleKey });
          if (syncToCloud) pushSettings(budget, getCycleEnergyKWh(get().ledger));
        },

        setThemePreference: (themePreference) => commit({ themePreference }),

        calibrateMeter: (meterReadingKWh) => {
          setAndRefresh({ ledger: calibrateLedger(get().ledger, meterReadingKWh) });
          pushSettings(get().budget, meterReadingKWh);
        },

        addCapture: (capture) => {
          commit({ captures: [capture, ...get().captures].slice(0, MAX_CAPTURES) });
        },

        dismissAlert: (id) => {
          const state = get();
          const alert = state.alerts.find((a) => a.id === id);
          if (!alert) return;
          commit({
            alerts: state.alerts.filter((a) => a.id !== id),
            dismissedAlertTypes: Array.from(new Set([...state.dismissedAlertTypes, alert.type])),
          });
        },

        resetCycle: () => {
          setAndRefresh({ ledger: resetLedgerCycle(get().ledger), dismissedAlertTypes: [] });
        },

        refreshAlerts: (now = Date.now()) => {
          set(evaluate(get(), now));
        },

        markAlertNotified: (type, at) => {
          const state = get();
          commit({ alertNotifications: { ...state.alertNotifications, [type]: { at, cycleKey: state.cycleKey } } });
        },

        syncCloudSettings: async () => {
          const state = get();
          return syncHouseholdSettingsToCloud({
            monthlyBudgetBs: state.budget.monthlyBudgetBs,
            ratePerKWh: state.budget.ratePerKWh,
            billingCycleStartDay: state.budget.billingCycleStartDay,
            lastMeterKWh: getCycleEnergyKWh(state.ledger),
          });
        },
      };
    },
    {
      name: STORAGE_KEY,
      version: STORE_VERSION,
      storage: createJSONStorage(() => throttledStorage),
      partialize: (state): PersistedState => ({
        budget: state.budget,
        ledger: state.ledger,
        captures: state.captures,
        themePreference: state.themePreference,
        cycleKey: state.cycleKey,
        dismissedAlertTypes: state.dismissedAlertTypes,
        alertNotifications: state.alertNotifications,
      }),
      migrate: (persisted, version) => migratePersistedState(persisted, version) as unknown as EnergyState,
      onRehydrateStorage: () => () => {
        useEnergyStore.setState({ hasHydrated: true });
        useEnergyStore.getState().refreshAlerts();
        void fetchHouseholdSettingsFromCloud().then((cloud) => {
          if (!cloud) return;
          const current = useEnergyStore.getState();
          current.updateBudget({
            monthlyBudgetBs: cloud.monthlyBudgetBs,
            ratePerKWh: cloud.ratePerKWh,
            billingCycleStartDay: cloud.billingCycleStartDay,
          }, { syncToCloud: false });
        });
      },
    }
  )
);
