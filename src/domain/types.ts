/**
 * Contratos del dominio: presupuesto, medidor y alertas.
 */

export interface BudgetConfig {
  ratePerKWh: number; // Bs/kWh
  monthlyBudgetBs: number;
  billingCycleStartDay: number; // 1..28
  warningThresholdPct: number; // 50..99
}

/** Consumo diario en kWh indexado por fecha local YYYY-MM-DD. */
export type DailyEnergyMap = Record<string, number>;

export interface DailyConsumption {
  date: string;
  dayLabel: string;
  energyKWh: number;
  costBs: number;
  isToday: boolean;
}

export type AlertType = 'budget_warning' | 'budget_exceeded';
export type AlertSeverity = 'warning' | 'critical';

export interface ActiveAlert {
  id: string;
  type: AlertType;
  title: string;
  message: string;
  severity: AlertSeverity;
  timestamp: number;
}

export type CaptureSource = 'ocr' | 'manual';

export interface MeterCaptureRecord {
  id: string;
  imageUri: string | null;
  detectedKWh: number;
  costBs: number;
  timestamp: number;
  meterSerial: string | null;
  confidence: number | null;
  source: CaptureSource;
  cloudSynced: boolean;
}

export interface BillingCycle {
  start: Date;
  /** Inicio del siguiente ciclo (exclusivo). */
  end: Date;
  lengthDays: number;
  /** Día actual dentro del ciclo, empezando en 1. */
  dayOfCycle: number;
  daysRemaining: number;
}

export type BudgetStatus = 'ok' | 'warning' | 'exceeded';

export interface FinancialProjection {
  cycleEnergyKWh: number;
  currentCostBs: number;
  projectedCostBs: number;
  projectedEnergyKWh: number;
  budgetConsumedPct: number;
  remainingBudgetBs: number;
  overBudgetBs: number;
  projectedOverBudgetBs: number;
  averageDailyCostBs: number;
  status: BudgetStatus;
  cycle: BillingCycle;
}
