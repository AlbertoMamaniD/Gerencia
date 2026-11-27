/**
 * Normaliza la foto para OCR y conserva el detalle de los dígitos en ambas orientaciones.
 */

import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

const OCR_MAX_EDGE = 2400;
const OCR_MIN_CROP_EDGE = 768;
const OCR_MAX_BASE64_CHARS = 4_000_000;

export interface PreparedImage {
  uri: string;
  base64: string;
}

export interface ImageCrop {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export async function prepareImageForOcr(uri: string, width: number, height: number, crop?: ImageCrop): Promise<PreparedImage> {
  let context = ImageManipulator.manipulate(uri);
  if (crop) {
    // El decodificador entrega las dimensiones de la foto ya orientada.
    const decoded = await context.renderAsync();
    const originX = Math.min(decoded.width - 1, Math.max(0, Math.floor(crop.left * decoded.width)));
    const originY = Math.min(decoded.height - 1, Math.max(0, Math.floor(crop.top * decoded.height)));
    width = Math.max(1, Math.min(decoded.width, Math.ceil(crop.right * decoded.width)) - originX);
    height = Math.max(1, Math.min(decoded.height, Math.ceil(crop.bottom * decoded.height)) - originY);
    context = ImageManipulator.manipulate(decoded);
    context.crop({ originX, originY, width, height });
  }
  const edge = Math.max(width, height);
  const target = Math.min(OCR_MAX_EDGE, crop ? Math.max(edge, OCR_MIN_CROP_EDGE) : edge);
  if (target !== edge) {
    context.resize(width >= height ? { width: target } : { height: target });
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
