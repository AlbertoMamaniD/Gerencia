/**
 * Normaliza la foto para OCR y conserva el detalle de los dígitos en ambas orientaciones.
 */

import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

const OCR_MAX_EDGE = 2400;
const OCR_MAX_BASE64_CHARS = 4_000_000;

export interface PreparedImage {
  uri: string;
  base64: string;
}

export async function prepareImageForOcr(uri: string, width: number, height: number): Promise<PreparedImage> {
  const context = ImageManipulator.manipulate(uri);
  if (Math.max(width, height) > OCR_MAX_EDGE) {
    context.resize(width >= height ? { width: OCR_MAX_EDGE } : { height: OCR_MAX_EDGE });
  }
  const rendered = await context.renderAsync();
  for (const compress of [0.9, 0.72, 0.55]) {
    const result = await rendered.saveAsync({ compress, format: SaveFormat.JPEG, base64: true });
    if (result.base64 && result.base64.length <= OCR_MAX_BASE64_CHARS) {
      return { uri: result.uri, base64: result.base64 };
    }
  }
  throw new Error('No se pudo preparar la foto para el escáner.');
}
