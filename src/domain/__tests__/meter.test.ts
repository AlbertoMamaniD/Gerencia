import {
  calibrateLedger,
  createLedger,
  DAILY_RETENTION_DAYS,
  getCycleEnergyKWh,
  MeterLedger,
  resetLedgerCycle,
  toLocalDateKey,
} from '../meter';

const at = (d: number, h = 12) => new Date(2026, 9, d, h, 0, 0);

describe('toLocalDateKey', () => {
  it('usa la fecha local (no UTC)', () => {
    expect(toLocalDateKey(new Date(2026, 9, 31, 21, 30))).toBe('2026-10-31');
    expect(toLocalDateKey(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});

describe('calibrateLedger', () => {
  it('primera lectura inicializa la base del ciclo y el medidor', () => {
    const ledger = calibrateLedger(createLedger(0), 12345.6, at(1));
    expect(ledger.meterKWh).toBe(12345.6);
    expect(ledger.cycleStartKWh).toBe(12345.6);
    expect(getCycleEnergyKWh(ledger)).toBe(0);
  });

  it('lectura posterior mayor suma consumo al día y al medidor', () => {
    let ledger = calibrateLedger(createLedger(0), 1000, at(1));
    ledger = calibrateLedger(ledger, 1005.5, at(1));
    expect(ledger.meterKWh).toBe(1005.5);
    expect(ledger.daily['2026-10-01']).toBe(5.5);
    expect(getCycleEnergyKWh(ledger)).toBe(5.5);

    ledger = calibrateLedger(ledger, 1010, at(2));
    expect(ledger.meterKWh).toBe(1010);
    expect(ledger.daily['2026-10-02']).toBe(4.5);
    expect(getCycleEnergyKWh(ledger)).toBe(10);
  });

  it('lectura menor (corrección) ajusta la lectura conservando el consumo', () => {
    let ledger = { ...createLedger(0), meterKWh: 1050, cycleStartKWh: 1000, daily: {} };
    // Usuario corrigió de 1050 a 1045
    ledger = calibrateLedger(ledger, 1045, at(1));
    expect(ledger.meterKWh).toBe(1045);
    expect(ledger.cycleStartKWh).toBe(995);
    expect(getCycleEnergyKWh(ledger)).toBe(50);
  });

  it('ignora lecturas inválidas', () => {
    const ledger = createLedger(100);
    expect(calibrateLedger(ledger, -1)).toBe(ledger);
    expect(calibrateLedger(ledger, Number.NaN)).toBe(ledger);
  });

  it('descarta días más antiguos que la retención', () => {
    let ledger: MeterLedger = { ...createLedger(0), meterKWh: 100, cycleStartKWh: 100, daily: { '2026-08-01': 3 } };
    ledger = calibrateLedger(ledger, 105, at(20));
    expect(ledger.daily['2026-08-01']).toBeUndefined();
    expect(Object.keys(ledger.daily).length).toBeLessThanOrEqual(DAILY_RETENTION_DAYS);
  });
});

describe('ciclo de facturación', () => {
  it('reiniciar el ciclo deja el consumo en cero', () => {
    const ledger = { ...createLedger(0), meterKWh: 50, cycleStartKWh: 0, daily: {} };
    expect(getCycleEnergyKWh(resetLedgerCycle(ledger))).toBe(0);
  });

  it('el consumo del ciclo nunca es negativo', () => {
    expect(getCycleEnergyKWh({ ...createLedger(0), meterKWh: 5, cycleStartKWh: 10, daily: {} })).toBe(0);
  });
});
