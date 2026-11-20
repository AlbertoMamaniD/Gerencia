/**
 * Validación y normalización de entradas del usuario.
 * Acepta coma o punto decimal (teclados en español escriben "0,85").
 */

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Convierte "1.234,56", "1234.56", "0,85" o " 12 " en número. Devuelve null si no es válido. */
export function parseDecimal(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  let text = raw.trim().replace(/\s/g, '');
  if (text === '') return null;

  const hasComma = text.includes(',');
  const hasDot = text.includes('.');
  if (hasComma && hasDot) {
    // El último separador es el decimal; el otro es de miles.
    if (text.lastIndexOf(',') > text.lastIndexOf('.')) {
      text = text.replace(/\./g, '').replace(',', '.');
    } else {
      text = text.replace(/,/g, '');
    }
  } else if (hasComma) {
    text = text.replace(',', '.');
  }

  if (!/^-?\d+(\.\d+)?$/.test(text) && !/^-?\d+\.$/.test(text) && !/^-?\.\d+$/.test(text)) {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

interface RangeOptions {
  label: string;
  min: number;
  max: number;
  integer?: boolean;
  unit?: string;
}

export function validateNumberInRange(raw: string, options: RangeOptions): ValidationResult<number> {
  const { label, min, max, integer, unit } = options;
  const value = parseDecimal(raw);
  if (value === null) {
    return { ok: false, error: `Ingresa ${label} con un número válido.` };
  }
  if (integer && !Number.isInteger(value)) {
    return { ok: false, error: `${capitalize(label)} debe ser un número entero.` };
  }
  if (value < min || value > max) {
    const suffix = unit ? ` ${unit}` : '';
    return { ok: false, error: `${capitalize(label)} debe estar entre ${min}${suffix} y ${max}${suffix}.` };
  }
  return { ok: true, value };
}

export const LIMITS = {
  monthlyBudgetBs: { min: 10, max: 100000 },
  ratePerKWh: { min: 0.01, max: 20 },
  billingCycleStartDay: { min: 1, max: 28 },
  meterReadingKWh: { min: 0, max: 9999999 },
} as const;

export function validateBudget(raw: string) {
  return validateNumberInRange(raw, { label: 'el presupuesto', unit: 'Bs', ...LIMITS.monthlyBudgetBs });
}

export function validateRate(raw: string) {
  return validateNumberInRange(raw, { label: 'la tarifa', unit: 'Bs/kWh', ...LIMITS.ratePerKWh });
}

export function validateCycleStartDay(raw: string) {
  return validateNumberInRange(raw, { label: 'el día de inicio', integer: true, ...LIMITS.billingCycleStartDay });
}

export function validateMeterReading(raw: string) {
  return validateNumberInRange(raw, { label: 'la lectura', unit: 'kWh', ...LIMITS.meterReadingKWh });
}

function capitalize(text: string): string {
  if (!text) return '';
  return text.charAt(0).toUpperCase() + text.slice(1);
}
