import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Alert, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import DashboardScreen from '@/app/(tabs)/index';
import LimitsScreen from '@/app/(tabs)/limits';
import ScannerScreen from '@/app/(tabs)/scanner';
import SettingsScreen from '@/app/(tabs)/settings';
import AuthCallbackScreen from '@/app/auth/callback';
import { isOcrConfigured } from '@/config/env';
import { CloudAuthError, completeGoogleSignIn, readStoredSession, signInWithGoogle, signOutCloudSession } from '@/services/cloud/supabaseAuth';
import { fetchHouseholdSettingsFromCloud } from '@/services/cloud/cloudSync';
import { OcrError, recognizeMeterReading, rememberMeterReading } from '@/services/ocr/meterOcrService';
import { prepareImageForOcr } from '@/services/ocr/prepareImage';
import { createInitialPersistedState } from '@/store/migrations';
import { initialRuntimeState, useEnergyStore } from '@/store/useEnergyStore';
import { renderWithProviders } from '@/test-utils/render';

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ granted: false, canAskAgain: false })),
  requestMediaLibraryPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: null })),
  getPendingResultAsync: jest.fn(() => Promise.resolve(null)),
}));

jest.mock('@/config/env', () => ({
  env: { geminiApiKey: '', supabaseUrl: '', supabaseAnonKey: '' },
  isOcrConfigured: jest.fn(() => false),
  isSupabaseConfigured: () => false,
  getSupabaseHost: () => null,
}));

jest.mock('@/services/ocr/prepareImage', () => ({
  prepareImageForOcr: jest.fn(async () => ({ uri: 'file:///meter.jpg', base64: 'cGhvdG8=' })),
}));

jest.mock('@/services/ocr/meterOcrService', () => ({
  ...jest.requireActual('@/services/ocr/meterOcrService'),
  recognizeMeterReading: jest.fn(),
  rememberMeterReading: jest.fn(),
}));

jest.mock('@/services/cloud/supabaseAuth', () => ({
  ...jest.requireActual('@/services/cloud/supabaseAuth'),
  readStoredSession: jest.fn(async () => null),
  completeGoogleSignIn: jest.fn(),
  signInWithGoogle: jest.fn(),
  signOutCloudSession: jest.fn(),
}));

jest.mock('@/services/cloud/cloudSync', () => ({
  ...jest.requireActual('@/services/cloud/cloudSync'),
  fetchHouseholdSettingsFromCloud: jest.fn(async () => null),
}));

const googleSession = { userId: 'google-user', email: 'casa@example.com', accessToken: 'a', refreshToken: 'r', expiresAt: 2e9 };

function selectMeterPhoto() {
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false, assets: [{ uri: 'file:///original.heic', width: 3000, height: 4000 }],
  });
  jest.mocked(isOcrConfigured).mockReturnValueOnce(true);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useLocalSearchParams).mockReturnValue({});
  jest.mocked(readStoredSession).mockResolvedValue(null);
  jest.mocked(fetchHouseholdSettingsFromCloud).mockResolvedValue(null);
  useEnergyStore.setState({ ...createInitialPersistedState(), ...initialRuntimeState, hasHydrated: true });
});

describe('Inicio', () => {
  it('muestra el resumen y las alertas activas', async () => {
    useEnergyStore.setState({ ledger: { meterKWh: 50, cycleStartKWh: 0, daily: {} } });
    useEnergyStore.getState().updateBudget({ monthlyBudgetBs: 10 });
    await renderWithProviders(<DashboardScreen />);
    expect(screen.getByText('Gasto del ciclo')).toBeOnTheScreen();
    expect(screen.getByText('Presupuesto agotado')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Cerrar aviso: Presupuesto agotado' }));
    expect(screen.queryByText('Presupuesto agotado')).toBeNull();
  });
});

describe('Presupuesto', () => {
  it('valida y guarda los límites', async () => {
    await renderWithProviders(<LimitsScreen />);
    const save = screen.getByTestId('save-limits');
    expect(save).toBeDisabled();

    await fireEvent.changeText(screen.getByTestId('budget-input'), '5');
    await fireEvent.press(screen.getByTestId('save-limits'));
    expect(screen.getByText('El presupuesto debe estar entre 10 Bs y 100000 Bs.')).toBeOnTheScreen();
    expect(useEnergyStore.getState().budget.monthlyBudgetBs).toBe(180);

    await fireEvent.press(screen.getByRole('radio', { name: '300 bolivianos' }));
    await fireEvent.press(screen.getByRole('radio', { name: '90%' }));
    await fireEvent.press(screen.getByTestId('save-limits'));

    expect(useEnergyStore.getState().budget).toMatchObject({ monthlyBudgetBs: 300, warningThresholdPct: 90 });
    expect(screen.getByText('Cambios guardados')).toBeOnTheScreen();
  });
});

describe('Escanear', () => {
  it('lectura manual: valida y calibra el medidor', async () => {
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByTestId('manual-entry'));
    await fireEvent.changeText(screen.getByTestId('reading-input'), 'abc');
    await fireEvent.press(screen.getByTestId('confirm-reading'));
    expect(screen.getByText('Ingresa la lectura con un número válido.')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByTestId('reading-input'), '12345,6');
    await fireEvent.press(screen.getByTestId('confirm-reading'));

    expect(await screen.findByText('Medidor calibrado')).toBeOnTheScreen();
    const state = useEnergyStore.getState();
    expect(state.ledger.meterKWh).toBeCloseTo(12345.6, 3);
    expect(state.captures[0]).toMatchObject({ detectedKWh: 12345.6, source: 'manual', cloudSynced: false });
    expect(screen.getByText('Ingresada a mano', { exact: false })).toBeOnTheScreen();
  });

  it('permiso de cámara denegado ofrece abrir ajustes', async () => {
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByTestId('take-photo'));
    expect(await screen.findByText('Permiso de cámara necesario')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Abrir ajustes del teléfono' })).toBeOnTheScreen();
  });

  it('descartar vuelve al estado inicial', async () => {
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByTestId('manual-entry'));
    await fireEvent.press(screen.getByRole('button', { name: 'Descartar' }));
    expect(screen.queryByTestId('reading-review')).toBeNull();
  });

  it('conserva la foto de galería y confirma los decimales antes de guardar', async () => {
    selectMeterPhoto();
    jest.mocked(recognizeMeterReading).mockResolvedValueOnce({
      detectedKWh: 123.0135, meterSerial: '00172', confidence: null, model: 'test', durationMs: 100,
    });
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Galería' }));
    expect(recognizeMeterReading).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByRole('button', { name: 'Analizar foto completa' }));
    const input = await screen.findByTestId('reading-input');
    expect(input).toHaveProp('value', '123,0135');
    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(expect.objectContaining({ allowsEditing: false }));
    expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
    expect(useEnergyStore.getState().captures).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('confirm-reading'));
    expect(useEnergyStore.getState().captures[0]).toMatchObject({ detectedKWh: 123.0135, source: 'ocr' });
  });

  it('redimensiona y mueve el marco, y recupera ese recorte desde la revisión', async () => {
    selectMeterPhoto();
    jest.mocked(recognizeMeterReading).mockRejectedValueOnce(new OcrError('Visor borroso', 'unreadable'));
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Galería' }));
    await fireEvent(await screen.findByTestId('crop-preview'), 'layout', { nativeEvent: { layout: { width: 300, height: 400 } } });
    const area = screen.getByTestId('crop-area');
    const touch = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y, pageX: x, pageY: y } });
    await fireEvent(area, 'responderGrant', touch(270, 360));
    await fireEvent(area, 'responderMove', touch(210, 270));
    await fireEvent(area, 'responderRelease', touch(210, 270));
    await fireEvent(area, 'responderGrant', touch(120, 140));
    await fireEvent(area, 'responderMove', touch(150, 160));
    await fireEvent(area, 'responderRelease', touch(150, 160));
    await fireEvent.press(screen.getByRole('button', { name: 'Analizar recorte' }));
    expect(prepareImageForOcr).toHaveBeenCalledWith('file:///original.heic', 3000, 4000, {
      left: 0.2, top: 0.15, right: 0.8, bottom: 0.725,
    });
    await fireEvent.press(await screen.findByRole('button', { name: 'Ajustar recorte' }));
    await fireEvent(await screen.findByTestId('crop-preview'), 'layout', { nativeEvent: { layout: { width: 300, height: 400 } } });
    expect(screen.getByRole('button', { name: 'Analizar recorte' })).toBeOnTheScreen();
    expect(screen.getByTestId('crop-frame')).toHaveStyle({ left: 60, top: 60, width: 180, height: 230 });
  });

  it('acerca la foto dentro del marco y analiza esa zona en coordenadas originales', async () => {
    selectMeterPhoto();
    jest.mocked(recognizeMeterReading).mockResolvedValueOnce({
      detectedKWh: 27, meterSerial: null, confidence: null, model: 'test', durationMs: 100,
    });
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Galería' }));
    await fireEvent(await screen.findByTestId('crop-preview'), 'layout', { nativeEvent: { layout: { width: 300, height: 400 } } });
    await fireEvent.press(screen.getByRole('button', { name: 'Acercar foto' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Analizar recorte' }));
    expect(prepareImageForOcr).toHaveBeenCalledWith('file:///original.heic', 3000, 4000, {
      left: 0.18, top: 0.18, right: 0.82, bottom: 0.82,
    });
  });

  it('ajusta el encuadre al separar dos dedos y conserva el marco en el lugar', async () => {
    selectMeterPhoto();
    jest.mocked(recognizeMeterReading).mockResolvedValueOnce({
      detectedKWh: 27, meterSerial: null, confidence: null, model: 'test', durationMs: 100,
    });
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Galería' }));
    await fireEvent(await screen.findByTestId('crop-preview'), 'layout', { nativeEvent: { layout: { width: 300, height: 400 } } });
    const area = screen.getByTestId('crop-area');
    const move = (first: number, second?: number) => ({ nativeEvent: {
      pageX: first, pageY: 200, locationX: first, locationY: 200,
      touches: (second === undefined ? [first] : [first, second]).map(pageX => ({ pageX, pageY: 200 })),
    } });
    await fireEvent(area, 'responderGrant', move(120));
    const secondFinger = move(120, 180);
    await fireEvent(area, 'touchStart', { nativeEvent: {
      ...secondFinger.nativeEvent, touches: { ...secondFinger.nativeEvent.touches, length: 2 },
    } });
    await fireEvent(area, 'responderMove', move(90, 210));
    await fireEvent(area, 'responderRelease', move(90, 210));
    expect(screen.getByTestId('crop-frame')).toHaveStyle({ left: 30, top: 40, width: 240, height: 320 });
    await fireEvent.press(screen.getByRole('button', { name: 'Analizar recorte' }));
    expect(prepareImageForOcr).toHaveBeenCalledWith('file:///original.heic', 3000, 4000, {
      left: 0.3, top: 0.3, right: 0.7, bottom: 0.7,
    });
  });

  it('guarda la corrección de la foto con los cuatro decimales', async () => {
    const imageHash = 'a'.repeat(64);
    selectMeterPhoto();
    jest.mocked(recognizeMeterReading).mockResolvedValueOnce({
      detectedKWh: 27, meterSerial: null, confidence: null, model: 'test', durationMs: 100, imageHash,
    });
    jest.mocked(rememberMeterReading).mockResolvedValueOnce(true);
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Galería' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Analizar foto completa' }));
    await fireEvent.changeText(await screen.findByTestId('reading-input'), '27,1254');
    await fireEvent.press(screen.getByTestId('confirm-reading'));

    expect(await screen.findByText('Medidor calibrado')).toBeOnTheScreen();
    expect(rememberMeterReading).toHaveBeenCalledTimes(1);
    expect(rememberMeterReading).toHaveBeenCalledWith(imageHash, 27.1254);
    expect(useEnergyStore.getState().captures[0]).toMatchObject({ detectedKWh: 27.1254, source: 'manual' });
  });

  it('permite reintentar con la misma foto después de un tiempo de espera', async () => {
    selectMeterPhoto();
    jest.mocked(isOcrConfigured).mockReturnValueOnce(true);
    jest.mocked(recognizeMeterReading).mockRejectedValueOnce(new OcrError('Tiempo de espera', 'timeout'))
      .mockResolvedValueOnce({ detectedKWh: 53064.7, meterSerial: null, confidence: null, model: 'test', durationMs: 100 });
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Galería' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Analizar foto completa' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Reintentar análisis' }));
    expect(await screen.findByTestId('reading-input')).toHaveProp('value', '53064,7');
    expect(recognizeMeterReading).toHaveBeenCalledTimes(2);
    expect(recognizeMeterReading).toHaveBeenNthCalledWith(2, { base64Image: 'cGhvdG8=' });
  });

  it('cuando la lectura retrocede pide escribirla antes de calibrar', async () => {
    useEnergyStore.setState({ ledger: { meterKWh: 2000, cycleStartKWh: 1950, daily: {} } });
    selectMeterPhoto();
    jest.mocked(recognizeMeterReading).mockResolvedValueOnce({
      detectedKWh: 182, confidence: 50, meterSerial: null, meterType: 'analog', model: 'test', durationMs: 100,
    });
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Galería' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Analizar foto completa' }));
    expect(await screen.findByText(/La foto mostró 182 kWh/)).toBeOnTheScreen();
    expect(screen.getByTestId('reading-input')).toHaveProp('value', '');
    await fireEvent.press(screen.getByTestId('confirm-reading'));
    expect(useEnergyStore.getState().ledger.meterKWh).toBe(2000);
  });

  it.each([
    ['unreadable', 'Lectura sin confirmar', true],
    ['not_a_meter', 'No parece un medidor eléctrico', false],
    ['network', 'Lectura automática no disponible', true],
  ] as const)('muestra el resultado apropiado cuando OCR responde %s', async (errorCode, title, manualEntry) => {
    selectMeterPhoto();
    jest.mocked(recognizeMeterReading).mockRejectedValueOnce(new OcrError('Prueba de lectura', errorCode));
    await renderWithProviders(<ScannerScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Galería' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Analizar foto completa' }));
    expect(await screen.findByText(title)).toBeOnTheScreen();
    expect(Boolean(screen.queryByTestId('reading-input'))).toBe(manualEntry);
  });

  it('recupera la foto si Android recreó la actividad de la app', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    try {
      jest.mocked(ImagePicker.getPendingResultAsync).mockResolvedValueOnce({
        canceled: false, assets: [{ uri: 'file:///pending.png', width: 1200, height: 1600 }],
      });
      jest.mocked(isOcrConfigured).mockReturnValueOnce(true);
      jest.mocked(recognizeMeterReading).mockResolvedValueOnce({
        detectedKWh: 42.7, meterSerial: null, confidence: null, model: 'test', durationMs: 100,
      });
      const view = await renderWithProviders(<ScannerScreen />);
      await fireEvent.press(await screen.findByRole('button', { name: 'Analizar foto completa' }));
      expect(await screen.findByTestId('reading-input')).toHaveProp('value', '42,7');
      await view.unmount();
    } finally {
      platform.restore();
    }
  });
});

describe('Ajustes', () => {
  it('cambia el tema y valida la tarifa con coma decimal', async () => {
    await renderWithProviders(<SettingsScreen />);
    await fireEvent.press(screen.getByRole('radio', { name: 'Oscuro' }));
    expect(useEnergyStore.getState().themePreference).toBe('dark');

    await fireEvent.changeText(screen.getByTestId('rate-input'), '0,92');
    await fireEvent.changeText(screen.getByTestId('cycle-day-input'), '40');
    await fireEvent.press(screen.getByTestId('save-tariff'));
    expect(screen.getByText('El día de inicio debe estar entre 1 y 28.')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByTestId('cycle-day-input'), '15');
    await fireEvent.press(screen.getByTestId('save-tariff'));
    expect(useEnergyStore.getState().budget).toMatchObject({ ratePerKWh: 0.92, billingCycleStartDay: 15 });
    expect(screen.getByText('Tarifa y ciclo guardados.')).toBeOnTheScreen();
  });

  it('muestra la opción de respaldar cuenta y abre el formulario', async () => {
    await renderWithProviders(<SettingsScreen />);
    expect(screen.getByText('¿Quieres respaldar tu cuenta entre varios dispositivos?')).toBeOnTheScreen();
    expect(screen.getByTestId('google-signin-btn')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('open-auth-btn'));
    expect(screen.getByTestId('auth-email-input')).toBeOnTheScreen();
    expect(screen.getByTestId('auth-password-input')).toBeOnTheScreen();
  });

  it('muestra el error de Google junto al botón y permite reintentar', async () => {
    jest.mocked(signInWithGoogle).mockRejectedValueOnce(new CloudAuthError('Revisa la redirección de Google', 'server'));
    await renderWithProviders(<SettingsScreen />);
    const google = screen.getByTestId('google-signin-btn');
    await fireEvent.press(google);
    expect(await screen.findByText('Revisa la redirección de Google')).toBeOnTheScreen();
    expect(google).toBeEnabled();
    expect(screen.queryByTestId('auth-email-input')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Cerrar aviso: Revisa la redirección de Google' }));
    expect(screen.queryByText('Revisa la redirección de Google')).toBeNull();
    jest.mocked(signInWithGoogle).mockImplementationOnce(async () => {
      jest.mocked(readStoredSession).mockResolvedValue(googleSession);
      return googleSession;
    });
    await fireEvent.press(google);
    expect(await screen.findByText(googleSession.email)).toBeOnTheScreen();
    expect(router.setParams).toHaveBeenCalledWith({ google: 'connected' });
  });

  it('restaura ajustes al regresar de Google', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ google: 'connected' });
    jest.mocked(readStoredSession).mockResolvedValue(googleSession);
    jest.mocked(fetchHouseholdSettingsFromCloud).mockResolvedValue({ monthlyBudgetBs: 300, ratePerKWh: 0.97, billingCycleStartDay: 15 });
    await renderWithProviders(<SettingsScreen />);
    expect(await screen.findByText('Sesión iniciada con Google.')).toBeOnTheScreen();
    await waitFor(() => expect(screen.getByTestId('rate-input')).toHaveProp('value', '0,97'));
    expect(screen.getByText(googleSession.email)).toBeOnTheScreen();
    expect(router.setParams).toHaveBeenCalledWith({ google: undefined });
    await fireEvent.press(screen.getByRole('button', { name: 'Cerrar aviso: Sesión iniciada con Google.' }));
    expect(screen.queryByText('Sesión iniciada con Google.')).toBeNull();
  });

  it('desvincula la cuenta de Google y vuelve a mostrar el acceso', async () => {
    jest.mocked(readStoredSession).mockResolvedValue(googleSession);
    jest.mocked(signOutCloudSession).mockImplementationOnce(async () => {
      jest.mocked(readStoredSession).mockResolvedValue(null);
    });
    const confirmDialog = jest.spyOn(Alert, 'alert');
    await renderWithProviders(<SettingsScreen />);
    await fireEvent.press(await screen.findByTestId('sign-out-btn'));
    const options = confirmDialog.mock.calls.at(-1)?.[2] ?? [];
    await act(async () => options.find((item) => item.text === 'Cerrar sesión')?.onPress?.());
    expect(signOutCloudSession).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('google-signin-btn')).toBeOnTheScreen();
  });

  it('reiniciar el ciclo pide confirmación', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert');
    await renderWithProviders(<SettingsScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Reiniciar ciclo de facturación' }));
    const buttons = alertSpy.mock.calls.at(-1)?.[2] ?? [];
    await act(async () => buttons.find((b) => b.text === 'Reiniciar')?.onPress?.());
    const { ledger } = useEnergyStore.getState();
    expect(ledger.meterKWh - ledger.cycleStartKWh).toBe(0);
  });
});

describe('Retorno de Google', () => {
  it('canjea el código y regresa a Ajustes', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ code: 'one-time' });
    jest.mocked(completeGoogleSignIn).mockResolvedValueOnce(googleSession);
    await renderWithProviders(<AuthCallbackScreen />);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith({ pathname: '/(tabs)/settings', params: { google: 'connected' } }));
    expect(completeGoogleSignIn).toHaveBeenCalledWith(expect.objectContaining({ code: 'one-time' }));
  });

  it('permite salir del retorno si Google negó el acceso', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ '#': 'error=access_denied' });
    jest.mocked(completeGoogleSignIn).mockRejectedValueOnce(new CloudAuthError('Acceso rechazado', 'server'));
    await renderWithProviders(<AuthCallbackScreen />);
    expect(await screen.findByText('Acceso rechazado')).toBeOnTheScreen();
    expect(completeGoogleSignIn).toHaveBeenCalledWith(expect.objectContaining({ error: 'access_denied' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Volver a Ajustes' }));
    expect(router.replace).toHaveBeenCalledWith('/(tabs)/settings');
  });

  it('reintenta el mismo código tras una caída temporal del servidor', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ code: 'retry-callback' });
    jest.mocked(completeGoogleSignIn).mockRejectedValueOnce(new CloudAuthError('Servidor temporalmente ocupado', 'temporary'))
      .mockResolvedValueOnce(googleSession);
    await renderWithProviders(<AuthCallbackScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Reintentar conexión' }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith({ pathname: '/(tabs)/settings', params: { google: 'connected' } }));
    expect(completeGoogleSignIn).toHaveBeenCalledTimes(2);
    expect(completeGoogleSignIn).toHaveBeenNthCalledWith(2, expect.objectContaining({ code: 'retry-callback' }));
  });
});
