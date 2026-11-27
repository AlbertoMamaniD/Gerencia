import { OcrError, parseOcrText, recognizeMeterReading, rememberMeterReading } from '../ocr/meterOcrService';
import { CloudAuthError } from '../cloud/supabaseAuth';
import { reconcileReadings } from '../../../supabase/functions/ocr-meter/reading';

const response = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) }) as unknown as Response;

const session = { accessToken: 'USER_JWT', refreshToken: 'r', expiresAt: 9e9, userId: 'u1' };
const photoHash = 'a'.repeat(64);
const base = {
  base64Image: 'img',
  url: 'https://demo.supabase.co',
  anonKey: 'anon',
  getSession: jest.fn(() => Promise.resolve(session)),
};

describe('parseOcrText', () => {
  it('conserva cero y los decimales hasta la precisión del medidor', () => {
    expect(parseOcrText('{"is_meter":true,"kwh":0}').detectedKWh).toBe(0);
    expect(parseOcrText('{"is_meter":true,"kwh":"0042,0135"}').detectedKWh).toBe(42.0135);
  });

  it.each(['{"kwh":123}', '{"is_meter":true,"kwh":"0x10"}', '{"is_meter":true,"kwh":10000000}'])(
    'rechaza valores sin un medidor identificado o fuera del formato esperado: %s',
    (text) => expect(() => parseOcrText(text)).toThrow(expect.objectContaining({ code: 'unreadable' }))
  );
  it('lee kWh, serie y confianza', () => {
    expect(parseOcrText('{"is_meter":true,"kwh":12345.67,"serial":" CRE-123 ","confidence":97}')).toEqual({
      detectedKWh: 12345.67,
      meterSerial: 'CRE-123',
      confidence: 97,
    });
  });

  it('acepta markdown, kWh como texto y confianza 0..1', () => {
    expect(parseOcrText('```json\n{"is_meter":true,"kwh":"184,6","serial":null,"confidence":0.91}\n```')).toEqual({
      detectedKWh: 184.6,
      meterSerial: null,
      confidence: 91,
    });
  });

  it('procesa tipo de medidor y números con espacios de rodillos', () => {
    expect(
      parseOcrText('{"is_meter":true,"kwh":"01 452.7","serial":"SETAR-99","confidence":95,"meter_type":"analog"}')
    ).toEqual({
      detectedKWh: 1452.7,
      meterSerial: 'SETAR-99',
      confidence: 95,
      meterType: 'analog',
    });
  });

  it('rechaza fotos que no son medidores', () => {
    expect(() => parseOcrText('{"is_meter":false}')).toThrow(expect.objectContaining({ code: 'not_a_meter' }));
  });

  it('distingue una pantalla sin energía de un medidor con una lectura por verificar', () => {
    expect(() => parseOcrText('{"is_meter":true,"kwh":null,"outcome":"no_energy_register"}'))
      .toThrow(expect.objectContaining({ code: 'no_energy_register' }));
    expect(() => parseOcrText('{"is_meter":true,"kwh":null,"suggested_kwh":530647.7}'))
      .toThrow(expect.objectContaining({ code: 'unreadable' }));
  });

  it('nunca inventa lecturas ni acepta valores absurdos', () => {
    expect(() => parseOcrText('{"is_meter":true,"kwh":null}')).toThrow(expect.objectContaining({ code: 'unreadable' }));
    expect(() => parseOcrText('{"is_meter":true,"kwh":1e12}')).toThrow(expect.objectContaining({ code: 'unreadable' }));
    expect(() => parseOcrText('no es json')).toThrow(expect.objectContaining({ code: 'unreadable' }));
    expect(() => parseOcrText('42')).toThrow(expect.objectContaining({ code: 'unreadable' }));
    expect(() => parseOcrText(undefined)).toThrow(expect.objectContaining({ code: 'server' }));
  });
});

describe('acuerdo de lecturas en la Edge Function', () => {
  const analog = { status: 'reading', register: 'mechanical', digits: '001452.713', serial: '001-AX' };
  const digital = { status: 'reading', register: 'obis_1_8_0', register_label: '1.8.0', digits: '0000', serial: null };

  it('conserva decimales y solo incluye el número de serie si coincide', () => {
    expect(reconcileReadings(analog, { ...analog, digits: '1452.713', serial: '001-BX' })).toEqual({
      is_meter: true, kwh: 1452.713, serial: null, meter_type: 'analog',
    });
    expect(reconcileReadings(digital, { ...digital, register_label: 'OBIS 1 . 8 . 0' })).toMatchObject({
      is_meter: true, kwh: 0, meter_type: 'digital',
    });
  });

  it.each([
    { ...analog, digits: '0014527' },
    { ...analog, digits: '1452.?' },
    { ...analog, register: 'voltage' },
    { ...analog, register: 'total_kwh' },
    { ...analog, status: 'unreadable' },
    { status: 'not_a_meter' },
  ])('pide revisión si la evidencia no concuerda: %o', (other) => {
    expect(reconcileReadings(analog, other)).toEqual({ is_meter: true, kwh: null });
  });

  it('descarta una imagen cuando ambos análisis coinciden en que no muestra un medidor', () => {
    expect(reconcileReadings({ status: 'not_a_meter' }, { status: 'not_a_meter' })).toEqual({ is_meter: false });
  });

  it('convierte el registro Energy de 2 Wh a 0.002 kWh sin usar los otros números del visor', () => {
    const wattHours = { status: 'reading', register: 'display_energy', digits: '224', unit: 'Wh', serial: '',
      display_rows: [{ digits: '224', unit: 'V' }, { digits: '0', unit: 'W' }, { digits: '2', unit: 'Wh', unit_label: 'Wh', unit_location: 'display' }] };
    expect(reconcileReadings(wattHours, { ...wattHours, digits: '0.002', unit: 'kWh',
      display_rows: [{ digits: '0.002', unit: 'kWh', unit_label: 'kW·h', unit_location: 'register_label' }] })).toMatchObject({
      is_meter: true, kwh: 0.002, meter_type: 'digital', verified_register: true,
    });
  });

  it('compara una tercera observación cuando los primeros análisis discrepan', () => {
    const row = { digits: '8,22', unit: 'kWh', unit_label: 'kWh', unit_location: 'display' };
    const energy = { status: 'reading', register: 'display_energy', display_rows: [row] };
    const wrongRow = { ...energy, display_rows: [{ digits: '256.3', unit: 'W' }] };
    expect(reconcileReadings(energy, wrongRow, energy)).toMatchObject({ kwh: 8.22 });
    expect(reconcileReadings(energy, { ...energy, display_rows: [{ ...row, digits: '8.27' }] }, null))
      .toEqual({ is_meter: true, kwh: null });
    expect(reconcileReadings(energy, { status: 'unreadable' }, null)).toEqual({ is_meter: true, kwh: null });
  });

  it('rechaza una cifra sugerida sin una fila de energía identificada', () => {
    const power = { status: 'reading', register: 'display_energy', digits: '25.63', unit: 'kWh',
      display_rows: [{ digits: '25.63', unit: 'W' }, { digits: '223.8', unit: 'V' }] };
    expect(reconcileReadings(power, power, null)).toEqual({ is_meter: true, kwh: null });
    const partial = { ...power, display_rows: [{ digits: '8.22', unit: 'kWh' }, { digits: '5.15', unit: 'kWh' }] };
    expect(reconcileReadings(partial, partial, null)).toEqual({ is_meter: true, kwh: null });
  });

  it.each([
    { unit_label: '', unit_location: 'none' },
    { unit_label: '1200imp/kWh', unit_location: 'register_label' },
    { unit_label: 'Wh', unit_location: 'display' },
  ])('exige evidencia visible de la unidad aunque coincidan los dígitos: %o', (label) => {
    const reading = { status: 'reading', register: 'display_energy',
      display_rows: [{ digits: '6.88', unit: 'kWh', ...label }] };
    expect(reconcileReadings(reading, reading, reading)).toEqual({ is_meter: true, kwh: null });
  });

  it('exige el código visible para interpretar una lectura digital OBIS sin unidad', () => {
    const reading = { ...digital, register_label: '1.8.1' };
    expect(reconcileReadings(reading, reading)).toEqual({ is_meter: true, kwh: null });
  });

  it('conserva la magnitud de MWh y distingue el prefijo minúsculo', () => {
    const row = { digits: '1.25', unit: 'MWh', unit_label: 'MWh', unit_location: 'display' };
    const valid = { status: 'reading', register: 'display_energy', display_rows: [row] };
    const withoutMega = { ...valid, display_rows: [{ ...row, unit_label: 'mWh' }] };
    expect(reconcileReadings(valid, valid)).toMatchObject({ kwh: 1250 });
    expect(reconcileReadings(withoutMega, withoutMega)).toEqual({ is_meter: true, kwh: null });
  });

  it('oculta la cifra 530647.7 cuando solo una observación la leyó', () => {
    const wrong = { status: 'reading', register: 'obis_1_8_0', register_label: '180', digits: '530647.7', unit: 'kWh' };
    expect(reconcileReadings(wrong, { status: 'unreadable' }, null)).toEqual({ is_meter: true, kwh: null });
  });

  it('descarta la transcripción OBIS que se contradice en el decimal y acepta dos lecturas coherentes', () => {
    const displayRow = { digits: '53064.7', unit: 'kWh', unit_location: 'display', unit_label: 'kW h' };
    const reading = { ...digital, digits: '53064.7', unit: 'kWh', display_rows: [displayRow] };
    const contradictory = { ...reading, display_rows: [{ ...displayRow, digits: '530647' }] };
    expect(reconcileReadings(contradictory, reading)).toEqual({ is_meter: true, kwh: null });
    expect(reconcileReadings(contradictory, reading, { ...reading, digits: '53064,7' }))
      .toMatchObject({ kwh: 53064.7, meter_type: 'digital' });
  });

  it('identifica equipos que solo muestran V y A sin convertir esos números a energía', () => {
    expect(reconcileReadings({ status: 'no_energy_register' }, { status: 'no_energy_register' })).toEqual({
      is_meter: true, kwh: null, outcome: 'no_energy_register',
    });
  });
});

describe('recognizeMeterReading (Edge Function)', () => {
  beforeEach(() => {
    base.getSession.mockClear();
  });

  it('conserva la referencia de la foto y muestra si la lectura ya fue confirmada', async () => {
    const text = '{"is_meter":true,"kwh":27.125,"confirmed_by_user":true}';
    const fetchImpl = jest.fn().mockResolvedValue(response({ text, imageHash: photoHash, cached: true }));
    await expect(recognizeMeterReading({ ...base, fetchImpl })).resolves.toMatchObject({
      imageHash: photoHash, confirmedByUser: true, detectedKWh: 27.125, cached: true,
    });
  });

  it('conserva una foto ambigua para que la lectura ingresada a mano se pueda recuperar', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response({ text: '{"is_meter":true,"kwh":null}', imageHash: photoHash }));
    await expect(recognizeMeterReading({ ...base, fetchImpl })).rejects.toMatchObject({
      code: 'unreadable', imageHash: photoHash,
    });
  });

  it('envía la corrección sobre la foto analizada con el token del usuario', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response({ confirmed: true }));
    await expect(rememberMeterReading(photoHash, 27.125, { ...base, fetchImpl })).resolves.toBe(true);
    const [, request] = fetchImpl.mock.calls[0];
    expect(request.headers.Authorization).toBe('Bearer USER_JWT');
    expect(JSON.parse(request.body)).toEqual({ action: 'confirm', imageHash: photoHash, kwh: 27.125 });
  });

  it('sin Supabase configurado pide lectura manual', async () => {
    await expect(recognizeMeterReading({ ...base, url: '' })).rejects.toMatchObject({ code: 'not_configured' });
  });

  it('sin imagen falla con mensaje claro', async () => {
    await expect(recognizeMeterReading({ ...base, base64Image: '' })).rejects.toMatchObject({ code: 'unreadable' });
  });

  it('usa el token del usuario (no la anon key) y no envía claves de Gemini', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response({ model: 'm1', text: '{"is_meter":true,"kwh":100,"confidence":95}' }));
    const r = await recognizeMeterReading({ ...base, fetchImpl });
    expect(r).toMatchObject({ detectedKWh: 100, model: 'm1' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://demo.supabase.co/functions/v1/hyper-endpoint');
    expect(init.headers.Authorization).toBe('Bearer USER_JWT');
    expect(init.body).not.toMatch(/AIza|key/i);
  });

  it('usa el nombre de función configurado (el slug de Supabase no se puede renombrar)', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response({ text: '{"is_meter":true,"kwh":7}' }));
    await recognizeMeterReading({ ...base, fetchImpl, functionName: 'hyper-endpoint' });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://demo.supabase.co/functions/v1/hyper-endpoint');
  });

  it('reintenta una vez renovando la sesión si el token fue rechazado', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(response({}, 401))
      .mockResolvedValueOnce(response({ text: '{"is_meter":true,"kwh":5}' }));
    const r = await recognizeMeterReading({ ...base, fetchImpl });
    expect(r.detectedKWh).toBe(5);
    expect(base.getSession.mock.calls).toEqual([[false], [true]]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    [404, 'not_configured'],
    [503, 'not_configured'],
    [413, 'too_large'],
    [429, 'quota'],
    [500, 'server'],
  ])('HTTP %s → %s', async (status, code) => {
    const fetchImpl = jest.fn().mockResolvedValue(response({}, status));
    await expect(recognizeMeterReading({ ...base, fetchImpl })).rejects.toMatchObject({ code });
  });

  it('red caída, tiempo agotado y fallo de sesión', async () => {
    await expect(
      recognizeMeterReading({ ...base, fetchImpl: jest.fn().mockRejectedValue(new TypeError('net')) })
    ).rejects.toMatchObject({ code: 'network' });

    const abort = Object.assign(new Error('a'), { name: 'AbortError' });
    await expect(recognizeMeterReading({ ...base, fetchImpl: jest.fn().mockRejectedValue(abort) })).rejects.toMatchObject({
      code: 'timeout',
    });

    const offline = jest.fn(() => Promise.reject(new CloudAuthError('x', 'network')));
    await expect(recognizeMeterReading({ ...base, getSession: offline, fetchImpl: jest.fn() })).rejects.toMatchObject({
      code: 'network',
    });

    const disabled = jest.fn(() => Promise.reject(new CloudAuthError('x', 'anonymous_disabled')));
    await expect(recognizeMeterReading({ ...base, getSession: disabled, fetchImpl: jest.fn() })).rejects.toBeInstanceOf(
      OcrError
    );
  });

  it('una foto que no es medidor se informa', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response({ text: '{"is_meter":false}' }));
    await expect(recognizeMeterReading({ ...base, fetchImpl })).rejects.toMatchObject({ code: 'not_a_meter' });
  });
});

describe('normalizeFunctionSlug', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { normalizeFunctionSlug, DEFAULT_OCR_FUNCTION } = require('@/config/env');
  it.each([
    [undefined, DEFAULT_OCR_FUNCTION],
    ['', DEFAULT_OCR_FUNCTION],
    [' ocr-meter ', 'ocr-meter'],
    ['../../otra', DEFAULT_OCR_FUNCTION],
    ['ocr meter', DEFAULT_OCR_FUNCTION],
  ])('%s → %s', (input, expected) => {
    expect(normalizeFunctionSlug(input)).toBe(expected);
  });
});
