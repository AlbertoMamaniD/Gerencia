export const REGISTERS = ['mechanical', 'obis_1_8_0', 'display_energy', 'unknown'] as const;
export const ENERGY_UNITS = ['Wh', 'kWh', 'MWh', 'unknown'] as const;
export const DISPLAY_UNITS = [...ENERGY_UNITS, 'W', 'kW', 'V', 'A', 'Hz', 'PF', 'VA', 'var', 'kvarh'] as const;
export const UNIT_LOCATIONS = ['display', 'register_label', 'none'] as const;
type MeterType = 'analog' | 'digital';

interface Reading {
  kwh: number;
  meterType: MeterType;
  serial: string | null;
}

interface ScanReading {
  is_meter: boolean;
  kwh?: number | null;
  suggested_kwh?: number;
  serial?: string | null;
  meter_type?: MeterType;
  verified_register?: true;
  outcome?: 'no_energy_register';
}

function singleEnergyRow(rows: unknown) {
  if (!Array.isArray(rows) || rows.length > 8) return null;
  const energyRows = rows.filter((row) => row && typeof row === 'object' &&
    (row.unit === 'Wh' || row.unit === 'kWh' || row.unit === 'MWh'));
  if (energyRows.length !== 1) return null;
  const row = energyRows[0];
  const { unit, unit_label, unit_location } = row;
  if (unit_location !== 'display' && unit_location !== 'register_label') return null;
  if (typeof unit_label !== 'string') return null;
  const label = unit_label.replace(/[\s.·⋅]/g, '');
  if (label.toLowerCase() !== unit.toLowerCase() || (unit === 'MWh' && !label.startsWith('M'))) return null;
  return row as { digits: unknown; unit: unknown };
}

function toEnergyTicks(digits: unknown, unit: unknown): number | null {
  if (typeof digits !== 'string' || !/^\d{1,12}(?:[.,]\d{1,4})?$/.test(digits)) return null;
  if (unit !== 'Wh' && unit !== 'kWh' && unit !== 'MWh') return null;
  const unitPower = unit === 'Wh' ? -3 : unit === 'MWh' ? 3 : 0;
  const [whole, fraction = ''] = digits.split(/[.,]/);
  const coefficient = Number(whole + fraction);
  const ticks = coefficient * 10 ** Math.max(0, 4 + unitPower - fraction.length)
    / 10 ** Math.max(0, fraction.length - 4 - unitPower);
  return Number.isSafeInteger(ticks) && ticks <= 9_999_999 * 10_000 ? ticks : null;
}

function parseReading(value: unknown): Reading | null {
  if (!value || typeof value !== 'object') return null;
  const observation = value as Record<string, unknown>;
  const { status, register, serial } = observation;
  if (status !== 'reading') return null;
  if (register !== 'mechanical' && register !== 'obis_1_8_0' && register !== 'display_energy') return null;
  const registerLabel = typeof observation.register_label === 'string' ? observation.register_label.replace(/\s/g, '') : '';
  if (register === 'obis_1_8_0' && !/^(?:OBIS)?(?:1\.8\.0|180)$/i.test(registerLabel)) return null;
  const row = singleEnergyRow(observation.display_rows);
  const measurement = register === 'display_energy' ? row : observation;
  if (!measurement) return null;
  const { digits, unit } = measurement;
  const mayAssumeKwh = register !== 'display_energy' && (unit === undefined || unit === 'unknown');
  const ticks = toEnergyTicks(digits, mayAssumeKwh ? 'kWh' : unit);
  if (ticks === null) return null;
  if (register === 'obis_1_8_0' && row && toEnergyTicks(row.digits, row.unit) !== ticks) return null;

  return {
    kwh: ticks / 10_000,
    meterType: register === 'mechanical' ? 'analog' : 'digital',
    serial: typeof serial === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} .\/-]{0,49}$/u.test(serial.trim())
      ? serial.trim()
      : null,
  };
}

function getStatus(value: unknown): unknown {
  return value && typeof value === 'object' && 'status' in value ? value.status : null;
}

export function reconcileReadings(...observations: unknown[]): ScanReading {
  const statuses = observations.map(getStatus);
  const readings = observations.map(parseReading).filter((reading): reading is Reading => reading !== null);
  for (const reading of readings) {
    const matches = readings.filter(peer => peer.kwh === reading.kwh && peer.meterType === reading.meterType);
    if (matches.length < 2) continue;
    const serial = matches.find(peer => peer.serial && matches.filter(other => other.serial === peer.serial).length >= 2)?.serial;
    return { is_meter: true, kwh: reading.kwh, serial: serial ?? null, meter_type: reading.meterType,
      ...(reading.meterType === 'digital' ? { verified_register: true } : {}) };
  }

  if (readings.length === 0 && statuses.filter(status => status === 'not_a_meter').length >= 2) return { is_meter: false };
  const noEnergy = statuses.filter(status => status === 'no_energy_register').length;
  const negative = statuses.filter(status => status === 'no_energy_register' || status === 'not_a_meter').length;
  if (negative >= 2 && noEnergy > 0 && readings.length === 0) {
    return { is_meter: true, kwh: null, outcome: 'no_energy_register' };
  }

  return { is_meter: true, kwh: null };
}
