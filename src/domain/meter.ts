/**
 * Libro del medidor: acumula el consumo real a partir de las lecturas registradas
 * (por foto OCR o entrada manual) y mantiene el historial diario.
 *
 * Modelo:
 *   meterKWh       → lectura acumulada actual del medidor de la distribuidora.
 *   cycleStartKWh  → lectura del medidor al iniciar el ciclo de facturación.
 * Cada nueva lectura mayor que la anterior suma la diferencia al consumo del día y del ciclo.
 */

import { calculateCostBs, roundTo } from './billing';
import { DailyConsumption, DailyEnergyMap } from './types';

export interface MeterLedger {
  meterKWh: number;
  cycleStartKWh: number;
  daily: DailyEnergyMap;
}

/** Diferencia máxima aceptada entre dos lecturas; por encima se considera error de lectura. */
export const MAX_PLAUSIBLE_DELTA_KWH = 500;
/** Días de historial diario que se conservan. */
export const DAILY_RETENTION_DAYS = 35;

const DAY_LABELS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

/** Fecha local en formato YYYY-MM-DD (no UTC: evita que el día cambie a las 20:00 en Bolivia). */
export function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function createLedger(initialMeterKWh = 0): MeterLedger {
  return { meterKWh: initialMeterKWh, cycleStartKWh: initialMeterKWh, daily: {} };
}

export function getCycleEnergyKWh(ledger: MeterLedger): number {
  return roundTo(Math.max(0, ledger.meterKWh - ledger.cycleStartKWh), 3);
}

function pruneDaily(daily: DailyEnergyMap, now: Date): DailyEnergyMap {
  const oldestKey = toLocalDateKey(addDays(now, -(DAILY_RETENTION_DAYS - 1)));
  const result: DailyEnergyMap = {};
  for (const [key, value] of Object.entries(daily)) {
    if (key >= oldestKey) result[key] = value;
  }
  return result;
}

/**
 * Registra o calibra una nueva lectura del medidor.
 * - Si es la primera lectura (meterKWh === 0), inicializa la base del ciclo.
 * - Si es una lectura mayor, suma la diferencia al consumo del día y actualiza la lectura del medidor.
 * - Si es una lectura menor (corrección/calibración manual), ajusta la lectura manteniendo el consumo del ciclo.
 */
export function calibrateLedger(ledger: MeterLedger, meterReadingKWh: number, at: Date = new Date()): MeterLedger {
  if (!Number.isFinite(meterReadingKWh) || meterReadingKWh < 0) return ledger;

  if (ledger.meterKWh === 0) {
    return {
      ...ledger,
      meterKWh: roundTo(meterReadingKWh, 4),
      cycleStartKWh: roundTo(meterReadingKWh, 4),
    };
  }

  const delta = meterReadingKWh - ledger.meterKWh;

  // Si la lectura retrocedió o es un salto no plausible, ajustamos la lectura conservando el consumo medido del ciclo
  if (delta < 0 || delta > MAX_PLAUSIBLE_DELTA_KWH) {
    return {
      ...ledger,
      meterKWh: roundTo(meterReadingKWh, 4),
      cycleStartKWh: roundTo(ledger.cycleStartKWh + delta, 4),
    };
  }

  // Lectura idéntica: sin cambios
  if (delta === 0) {
    return ledger;
  }

  // Lectura mayor válida: suma al día actual
  const key = toLocalDateKey(at);
  const daily = pruneDaily({ ...ledger.daily, [key]: roundTo((ledger.daily[key] ?? 0) + delta, 4) }, at);

  return {
    ...ledger,
    meterKWh: roundTo(meterReadingKWh, 4),
    daily,
  };
}

export function resetLedgerCycle(ledger: MeterLedger): MeterLedger {
  return { ...ledger, cycleStartKWh: ledger.meterKWh };
}

/** Serie de los últimos 7 días (incluye hoy) para el gráfico semanal. */
export function buildWeeklySeries(daily: DailyEnergyMap, ratePerKWh: number, today: Date = new Date()): DailyConsumption[] {
  const series: DailyConsumption[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    const date = addDays(today, -offset);
    const key = toLocalDateKey(date);
    const energyKWh = roundTo(daily[key] ?? 0, 2);
    series.push({
      date: key,
      dayLabel: offset === 0 ? 'Hoy' : DAY_LABELS[date.getDay()],
      energyKWh,
      costBs: calculateCostBs(energyKWh, ratePerKWh),
      isToday: offset === 0,
    });
  }
  return series;
}

/**
 * Historial de ejemplo en la primera ejecución
 * (6 días previos, sin incluir hoy). Determinista para que sea reproducible.
 */
export function createDemoDaily(today: Date = new Date()): DailyEnergyMap {
  const daily: DailyEnergyMap = {};
  for (let offset = 6; offset >= 1; offset--) {
    const key = toLocalDateKey(addDays(today, -offset));
    daily[key] = roundTo(5.2 + Math.sin(offset * 1.3) * 1.6, 2);
  }
  return daily;
}
