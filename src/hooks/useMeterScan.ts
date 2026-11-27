/**
 * Flujo del escáner de medidor:
 *   foto → recorte opcional → OCR → revisión → calibración y respaldo.
 * La lectura siempre se confirma (y puede corregirse) antes de calibrar.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { isOcrConfigured, isSupabaseConfigured } from '@/config/env';
import { calculateCostBs, roundTo } from '@/domain/billing';
import { OcrError, OcrScanResult, recognizeMeterReading, rememberMeterReading } from '@/services/ocr/meterOcrService';
import { ImageCrop, PreparedImage, prepareImageForOcr } from '@/services/ocr/prepareImage';
import { uploadMeterScan } from '@/services/cloud/supabaseStorage';
import { vibrate } from '@/services/notifications';
import { useEnergyStore } from '@/store/useEnergyStore';

export type ScanPhase = 'idle' | 'editing' | 'processing' | 'review' | 'saving';

export interface ScanFeedback {
  tone: 'success' | 'warning' | 'danger' | 'info';
  title: string;
  message?: string;
  /** Permite abrir los ajustes del sistema (permiso denegado). */
  action?: 'open-settings' | 'retry-ocr';
}

export interface MeterScanState {
  phase: ScanPhase;
  imageUri: string | null;
  result: OcrScanResult | null;
  imageHash?: string;
  feedback: ScanFeedback | null;
}

const INITIAL: MeterScanState = { phase: 'idle', imageUri: null, result: null, feedback: null };
const PHOTO_FEEDBACK = {
  not_a_meter: 'No parece un medidor eléctrico',
  no_energy_register: 'El visor no muestra energía acumulada',
  unreadable: 'Lectura sin confirmar',
  invalid_image: 'Foto incompatible',
} as const;

export function useMeterScan() {
  const [state, setState] = useState<MeterScanState>(INITIAL);
  const [photo, setPhoto] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [selection, setSelection] = useState<ImageCrop | null>(null);
  // Ignora resultados de un análisis anterior si el usuario ya empezó otro.
  const requestId = useRef(0);
  // Evita calibrar dos veces si se confirma repetidamente mientras se guarda.
  const saving = useRef(false);

  const selectPhoto = useCallback((asset: ImagePicker.ImagePickerAsset) => {
    requestId.current++;
    setPhoto(asset);
    setSelection(null);
    setState({ ...INITIAL, phase: 'editing', imageUri: asset.uri });
  }, []);

  const analyze = useCallback(async (crop?: ImageCrop) => {
    if (!photo) return;
    setSelection(crop ?? null);
    const id = ++requestId.current;
    setState({ phase: 'processing', imageUri: photo.uri, result: null, feedback: null });

    // Siempre se reduce y convierte a JPEG: menos datos y cumple el límite del bucket (JPEG ≤ 5 MB).
    let prepared: PreparedImage;
    try {
      prepared = await prepareImageForOcr(photo.uri, photo.width, photo.height, crop);
    } catch {
      if (id !== requestId.current) return;
      setState({
        ...INITIAL,
        phase: 'editing',
        imageUri: photo.uri,
        feedback: { tone: 'danger', title: 'No se pudo preparar la foto', message: 'Cambia el recorte o prueba con la foto completa.' },
      });
      return;
    }
    if (id !== requestId.current) return;

    if (!isOcrConfigured()) {
      setState({
        phase: 'review',
        imageUri: prepared.uri,
        result: null,
        feedback: {
          tone: 'info',
          title: 'Ingresa la lectura manualmente',
          message: 'La lectura automática no está configurada en esta instalación.',
        },
      });
      return;
    }

    try {
      const result = await recognizeMeterReading({ base64Image: prepared.base64 });
      if (id !== requestId.current) return;
      vibrate('success');
      setState({ phase: 'review', imageUri: prepared.uri, result, imageHash: result.imageHash, feedback: null });
    } catch (err) {
      if (id !== requestId.current) return;
      vibrate('warning');
      const message = err instanceof Error ? err.message : 'No se pudo procesar la imagen.';
      const reason = err instanceof OcrError ? err.code : 'server';
      const title = reason in PHOTO_FEEDBACK ? PHOTO_FEEDBACK[reason as keyof typeof PHOTO_FEEDBACK] : 'Lectura automática no disponible';
      if (err instanceof OcrError && (err.code === 'not_a_meter' || err.code === 'invalid_image')) {
        setState({ ...INITIAL, feedback: { tone: 'warning', title, message } });
        return;
      }
      // Conserva la foto para que el usuario pueda leer el visor al ingresar el valor.
      setState({
        phase: 'review',
        imageUri: prepared.uri,
        result: null,
        imageHash: err instanceof OcrError ? err.imageHash : undefined,
        feedback: {
          tone: 'warning',
          title,
          message,
          action: reason === 'timeout' || reason === 'network' || reason === 'server' ? 'retry-ocr' : undefined,
        },
      });
    }
  }, [photo]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    let active = true;
    void ImagePicker.getPendingResultAsync().then((pending) => {
      if (!active || requestId.current !== 0) return;
      if (pending && 'assets' in pending && pending.assets?.[0]) selectPhoto(pending.assets[0]);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [selectPhoto]);

  const pick = useCallback(
    async (source: 'camera' | 'library') => {
      try {
        const permission = source === 'camera' && Platform.OS !== 'web'
          ? await ImagePicker.requestCameraPermissionsAsync()
          : null;
        if (permission && !permission.granted) {
          setState((s) => ({
            ...s,
            feedback: {
              tone: 'warning',
              title: 'Permiso de cámara necesario',
              message: 'Actívalo en los ajustes del teléfono para fotografiar el medidor.',
              action: permission.canAskAgain ? undefined : 'open-settings',
            },
          }));
          return;
        }

        const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 1, allowsEditing: false };
        const picked =
          source === 'camera'
            ? await ImagePicker.launchCameraAsync(options)
            : await ImagePicker.launchImageLibraryAsync(options);
        const asset = picked.canceled ? undefined : picked.assets[0];
        if (asset?.uri) selectPhoto(asset);
      } catch {
        setState((s) => ({
          ...s,
          phase: 'idle',
          feedback: { tone: 'danger', title: 'No se pudo abrir la cámara o la galería.' },
        }));
      }
    },
    [selectPhoto]
  );

  const adjustCrop = useCallback(() => {
    if (!photo) return;
    requestId.current++;
    setState({ ...INITIAL, phase: 'editing', imageUri: photo.uri });
  }, [photo]);

  const startManualEntry = useCallback(() => {
    requestId.current++;
    setState((s) => ({ ...s, phase: 'review', result: null, feedback: null }));
  }, []);

  const discard = useCallback(() => {
    requestId.current++;
    setPhoto(null);
    setSelection(null);
    setState(INITIAL);
  }, []);

  const openSettings = useCallback(() => {
    void Linking.openSettings();
  }, []);

  const save = useCallback(
    async (readingKWh: number) => {
      const store = useEnergyStore.getState();
      const previousKWh = store.ledger.meterKWh;
      const { imageUri, result, imageHash } = state;
      setState((s) => ({ ...s, phase: 'saving' }));

      store.calibrateMeter(readingKWh);

      const manual = !result || result.confirmedByUser || result.detectedKWh !== readingKWh;
      const needsCorrection = imageHash && (!result || result.detectedKWh !== readingKWh);
      const [upload, remembered] = await Promise.all([
        imageUri && isSupabaseConfigured() ? uploadMeterScan(imageUri, {
          detectedKWh: readingKWh,
          previousKWh: roundTo(previousKWh, 4),
          differenceKWh: roundTo(readingKWh - previousKWh, 4),
          meterSerial: result?.meterSerial ?? null,
          confidence: result?.confidence ?? null,
        }) : null,
        needsCorrection ? rememberMeterReading(imageHash, roundTo(readingKWh, 4)).catch(() => false) : true,
      ]);
      const cloudSynced = upload?.success === true;
      const warnings = [
        upload && !upload.success ? upload.error : '',
        remembered ? '' : 'Vuelve a confirmar la corrección al escanear esta foto para sincronizarla.',
      ].filter(Boolean).join(' ');

      store.addCapture({
        id: `capture-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        imageUri,
        detectedKWh: readingKWh,
        costBs: calculateCostBs(readingKWh, store.budget.ratePerKWh),
        timestamp: Date.now(),
        meterSerial: result?.meterSerial ?? null,
        confidence: result?.confidence ?? null,
        source: manual ? 'manual' : 'ocr',
        cloudSynced,
      });

      vibrate('success');
      setPhoto(null);
      setSelection(null);
      setState({
        ...INITIAL,
        feedback: warnings
          ? { tone: 'warning', title: 'Medidor calibrado', message: `Guardado en el teléfono. ${warnings}` }
          : {
              tone: 'success',
              title: 'Medidor calibrado',
              message: cloudSynced ? 'La lectura y la foto se respaldaron en la nube.' : 'La lectura se guardó en el teléfono.',
            },
      });
    },
    [state]
  );

  const confirm = useCallback(
    async (readingKWh: number) => {
      if (saving.current) return;
      saving.current = true;
      try {
        await save(readingKWh);
      } finally {
        saving.current = false;
      }
    },
    [save]
  );

  const clearFeedback = useCallback(() => setState((s) => ({ ...s, feedback: null })), []);

  return { state, photo, selection, pick, analyze, adjustCrop, startManualEntry, discard, confirm, openSettings, clearFeedback };
}
