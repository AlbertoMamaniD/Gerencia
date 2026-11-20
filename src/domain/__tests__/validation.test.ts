import {
  parseDecimal,
  validateBudget,
  validateCycleStartDay,
  validateMeterReading,
  validateRate,
} from '../validation';

describe('parseDecimal', () => {
  it.each([
    ['0,85', 0.85],
    ['0.85', 0.85],
    [' 180 ', 180],
    ['1.234,56', 1234.56],
    ['1,234.56', 1234.56],
    ['12.', 12],
    [',5', 0.5],
    ['-3', -3],
  ])('"%s" → %s', (raw, expected) => {
    expect(parseDecimal(raw)).toBeCloseTo(expected, 6);
  });

  it.each(['', '   ', 'abc', '1,2,3x', '--1', '1e5'])('"%s" es inválido', (raw) => {
    expect(parseDecimal(raw)).toBeNull();
  });

  it('rechaza valores no string', () => {
    expect(parseDecimal(undefined as unknown as string)).toBeNull();
  });
});

describe('validadores de formulario', () => {
  it('presupuesto con mensajes claros', () => {
    expect(validateBudget('250')).toEqual({ ok: true, value: 250 });
    expect(validateBudget('5')).toEqual({ ok: false, error: 'El presupuesto debe estar entre 10 Bs y 100000 Bs.' });
    expect(validateBudget('')).toEqual({ ok: false, error: 'Ingresa el presupuesto con un número válido.' });
  });

  it('tarifa acepta coma decimal', () => {
    expect(validateRate('0,92')).toEqual({ ok: true, value: 0.92 });
    expect(validateRate('0').ok).toBe(false);
  });

  it('día de ciclo entero entre 1 y 28', () => {
    expect(validateCycleStartDay('15')).toEqual({ ok: true, value: 15 });
    expect(validateCycleStartDay('29').ok).toBe(false);
    expect(validateCycleStartDay('2,5')).toEqual({ ok: false, error: 'El día de inicio debe ser un número entero.' });
  });

  it('lectura de medidor', () => {
    expect(validateMeterReading('12345,6')).toEqual({ ok: true, value: 12345.6 });
    expect(validateMeterReading('-1').ok).toBe(false);
  });
});
