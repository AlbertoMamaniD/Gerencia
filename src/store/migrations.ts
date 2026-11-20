/**
 * Migración del estado guardado por versiones anteriores de la app,
 * para que los usuarios conserven su presupuesto, lecturas y calibraciones.
 */

import { AlertType, BudgetConfig, MeterCaptureRecord } from '@/domain/types';
import { createDemoDaily, MeterLedger } from '@/domain/meter';
import type { ThemePreference } from '@/theme/ThemeProvider';

export interface PersistedState {
  budget: BudgetConfig;
  ledger: MeterLedger;
  captures: MeterCaptureRecord[];
  themePreference: ThemePreference;
  /** Fecha (YYYY-MM-DD) de inicio del ciclo vigente; al cambiar, el ciclo se reinicia solo. */
  cycleKey: string | null;
  /** Alertas que el usuario cerró (se recuerdan entre aperturas de la app). */
  dismissedAlertTypes: AlertType[];
  /** Última notificación enviada por tipo, para no repetirla en cada apertura. */
  alertNotifications: Partial<Record<AlertType, AlertNotificationRecord>>;
}

export interface AlertNotificationRecord {
  at: number;
  cycleKey: string | null;
}

export const STORE_VERSION = 5;
export const MAX_CAPTURES = 50;

export const DEFAULT_BUDGET: BudgetConfig = {
  ratePerKWh: 0.85,
  monthlyBudgetBs: 180,
  billingCycleStartDay: 1,
  warningThresholdPct: 80,
};

export const DEMO_START_KWH = 12450.8;
export const DEMO_CYCLE_START_KWH = 12365.8;

/** Libro de demostración: ~85 kWh consumidos en el ciclo y 6 días de historial. */
export function createDemoLedger(now: Date = new Date()): MeterLedger {
  return { meterKWh: DEMO_START_KWH, cycleStartKWh: DEMO_CYCLE_START_KWH, daily: createDemoDaily(now) };
}

export function createInitialPersistedState(now: Date = new Date()): PersistedState {
  return {
    budget: DEFAULT_BUDGET,
    ledger: createDemoLedger(now),
    captures: [],
    themePreference: 'system',
    cycleKey: null,
    dismissedAlertTypes: [],
    alertNotifications: {},
  };
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function migrateLegacyCapture(raw: unknown): MeterCaptureRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const detectedKWh = num(c.detectedKWh, NaN);
  if (!Number.isFinite(detectedKWh)) return null;
  const imageUri = typeof c.imageUri === 'string' && c.imageUri ? c.imageUri : null;
  return {
    id: typeof c.id === 'string' ? c.id : `capture-${num(c.timestamp, Date.now())}`,
    imageUri,
    detectedKWh,
    costBs: num(c.costBs, 0),
    timestamp: num(c.timestamp, Date.now()),
    meterSerial: typeof c.meterSerial === 'string' ? c.meterSerial : null,
    confidence: typeof c.confidence === 'number' ? c.confidence : null,
    source: 'ocr',
    cloudSynced: imageUri?.startsWith('http') ?? false,
  };
}

/** Convierte el estado guardado al formato actual sin IoT. */
export function migratePersistedState(persisted: unknown, version: number, now: Date = new Date()): PersistedState {
  const base = createInitialPersistedState(now);
  if (!persisted || typeof persisted !== 'object') return base;
  const old = persisted as Record<string, unknown>;

  if (version >= 5) {
    const raw = old as Partial<PersistedState>;
    return {
      ...base,
      ...raw,
      budget: { ...DEFAULT_BUDGET, ...(raw.budget ?? {}) },
      ledger: { ...base.ledger, ...(raw.ledger ?? {}) },
    };
  }

  const oldBudget = (old.budget ?? old.budgetConfig ?? {}) as Record<string, unknown>;
  const oldLedger = (old.ledger ?? {}) as Record<string, unknown>;
  const oldCaptures = (old.captures ?? old.meterCaptures ?? []) as unknown[];

  const meterKWh = num(oldLedger.meterKWh, base.ledger.meterKWh);
  const cycleStartKWh = num(oldLedger.cycleStartKWh, base.ledger.cycleStartKWh);
  const daily = (oldLedger.daily && typeof oldLedger.daily === 'object' ? oldLedger.daily : base.ledger.daily) as Record<string, number>;

  return {
    ...base,
    budget: {
      ratePerKWh: num(oldBudget.ratePerKWh, DEFAULT_BUDGET.ratePerKWh),
      monthlyBudgetBs: num(oldBudget.monthlyBudgetBs, DEFAULT_BUDGET.monthlyBudgetBs),
      billingCycleStartDay: Math.min(28, Math.max(1, Math.round(num(oldBudget.billingCycleStartDay, 1)))),
      warningThresholdPct: num(oldBudget.warningThresholdPct, DEFAULT_BUDGET.warningThresholdPct),
    },
    ledger: {
      meterKWh,
      cycleStartKWh,
      daily,
    },
    captures: Array.isArray(oldCaptures)
      ? oldCaptures
          .map((c) => (c && typeof c === 'object' && 'source' in c ? (c as MeterCaptureRecord) : migrateLegacyCapture(c)))
          .filter((c): c is MeterCaptureRecord => c !== null)
          .slice(0, MAX_CAPTURES)
      : [],
    themePreference: (old.themePreference === 'light' || old.themePreference === 'dark' || old.themePreference === 'system')
      ? old.themePreference
      : 'system',
    cycleKey: typeof old.cycleKey === 'string' ? old.cycleKey : null,
    dismissedAlertTypes: Array.isArray(old.dismissedAlertTypes)
      ? (old.dismissedAlertTypes.filter((t) => t === 'budget_warning' || t === 'budget_exceeded') as AlertType[])
      : [],
    alertNotifications: (old.alertNotifications && typeof old.alertNotifications === 'object' ? old.alertNotifications : {}) as PersistedState['alertNotifications'],
  };
}
