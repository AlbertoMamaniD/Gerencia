export const REGISTERS = ['mechanical', 'total_kwh', 'obis_1_8_0', 'unknown'] as const;

function parseReading(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const { status, register, digits, serial } = value as Record<string, unknown>;
  if (status !== 'reading' || typeof digits !== 'string' || !/^\d{1,10}(?:\.\d{1,4})?$/.test(digits)) return null;
  if (register !== 'mechanical' && register !== 'total_kwh' && register !== 'obis_1_8_0') return null;
  const kwh = Number(digits);
  if (kwh > 9_999_999) return null;

  return {
    kwh,
    meterType: register === 'mechanical' ? 'analog' : 'digital',
    serial: typeof serial === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} .\/-]{0,49}$/u.test(serial.trim())
      ? serial.trim()
      : null,
  };
}

function isNonMeter(value: unknown): boolean {
  return !!value && typeof value === 'object' && 'status' in value && value.status === 'not_a_meter';
}

export function reconcileReadings(first: unknown, second: unknown) {
  if (isNonMeter(first) && isNonMeter(second)) return { is_meter: false };

  const a = parseReading(first);
  const b = parseReading(second);
  if (!a || !b || a.kwh !== b.kwh || a.meterType !== b.meterType) return { is_meter: true, kwh: null };

  return {
    is_meter: true,
    kwh: a.kwh,
    serial: a.serial === b.serial ? a.serial : null,
    meter_type: a.meterType,
  };
}
