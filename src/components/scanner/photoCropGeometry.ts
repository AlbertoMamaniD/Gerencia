import type { ImageCrop } from '@/services/ocr/prepareImage';

export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
type Box = ImageCrop;
export type CropFrame = { image: Box; selection: Box; zoom: number };
export type CropDrag = 'move' | 'pan' | 'n' | 's' | 'w' | 'e' | 'nw' | 'ne' | 'sw' | 'se';

export const MAX_CROP_ZOOM = 4;
const INITIAL_CROP: ImageCrop = { left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 };
const MIN_FRAME_SIZE = 36;
const HANDLE_HIT_RADIUS = 22;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
const width = (box: Box) => box.right - box.left;
const height = (box: Box) => box.bottom - box.top;

export function fitPhoto(view: Size, photo: Size): Box | null {
  if (![view.width, view.height, photo.width, photo.height].every(value => Number.isFinite(value) && value > 0)) return null;
  const scale = Math.min(view.width / photo.width, view.height / photo.height);
  const left = (view.width - photo.width * scale) / 2;
  const top = (view.height - photo.height * scale) / 2;
  return { left, top, right: view.width - left, bottom: view.height - top };
}

export function createCropFrame(image: Box, crop: ImageCrop = INITIAL_CROP): CropFrame {
  return {
    image,
    zoom: 1,
    selection: {
      left: image.left + crop.left * width(image),
      top: image.top + crop.top * height(image),
      right: image.left + crop.right * width(image),
      bottom: image.top + crop.bottom * height(image),
    },
  };
}

export function normalizedCrop({ image, selection }: CropFrame): ImageCrop {
  return {
    left: clamp((selection.left - image.left) / width(image), 0, 1),
    top: clamp((selection.top - image.top) / height(image), 0, 1),
    right: clamp((selection.right - image.left) / width(image), 0, 1),
    bottom: clamp((selection.bottom - image.top) / height(image), 0, 1),
  };
}

export function centerOf(box: Box): Point {
  return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
}

export function cropDragAt({ selection }: CropFrame, { x, y }: Point): CropDrag {
  const horizontal = Math.min(HANDLE_HIT_RADIUS, width(selection) / 3);
  const vertical = Math.min(HANDLE_HIT_RADIUS, height(selection) / 3);
  if (x < selection.left - horizontal || x > selection.right + horizontal
    || y < selection.top - vertical || y > selection.bottom + vertical) return 'pan';
  const side = Math.abs(x - selection.left) <= horizontal ? 'w' : Math.abs(x - selection.right) <= horizontal ? 'e' : '';
  const edge = Math.abs(y - selection.top) <= vertical ? 'n' : Math.abs(y - selection.bottom) <= vertical ? 's' : '';
  return (edge || side) ? `${edge}${side}` as CropDrag : 'move';
}

export function moveCrop(frame: CropFrame, view: Size, mode: CropDrag, delta: Point): CropFrame {
  if (mode === 'pan') return zoomPhoto(frame, view, frame.zoom, { x: 0, y: 0 }, delta);
  const { image, selection } = frame;
  const bounds = {
    left: Math.max(0, image.left), top: Math.max(0, image.top),
    right: Math.min(view.width, image.right), bottom: Math.min(view.height, image.bottom),
  };
  if (mode === 'move') {
    const left = clamp(selection.left + delta.x, bounds.left, bounds.right - width(selection));
    const top = clamp(selection.top + delta.y, bounds.top, bounds.bottom - height(selection));
    return { ...frame, selection: { left, top, right: left + width(selection), bottom: top + height(selection) } };
  }
  // Los recortes guardados de versiones anteriores pueden tener un marco más pequeño.
  const minWidth = Math.min(MIN_FRAME_SIZE, width(selection));
  const minHeight = Math.min(MIN_FRAME_SIZE, height(selection));
  return {
    ...frame,
    selection: {
      left: mode.includes('w') ? clamp(selection.left + delta.x, bounds.left, selection.right - minWidth) : selection.left,
      top: mode.includes('n') ? clamp(selection.top + delta.y, bounds.top, selection.bottom - minHeight) : selection.top,
      right: mode.includes('e') ? clamp(selection.right + delta.x, selection.left + minWidth, bounds.right) : selection.right,
      bottom: mode.includes('s') ? clamp(selection.bottom + delta.y, selection.top + minHeight, bounds.bottom) : selection.bottom,
    },
  };
}

export function zoomPhoto(frame: CropFrame, view: Size, requested: number, from: Point, to: Point = from): CropFrame {
  const { image, selection } = frame;
  const minimum = Math.max(1, frame.zoom * width(selection) / width(image), frame.zoom * height(selection) / height(image));
  const zoom = clamp(requested, minimum, MAX_CROP_ZOOM);
  const factor = zoom / frame.zoom;
  const w = width(image) * factor;
  const h = height(image) * factor;
  const left = clamp(to.x - (from.x - image.left) * factor,
    Math.max(selection.right - w, Math.min(0, view.width - w)), Math.min(selection.left, Math.max(0, view.width - w)));
  const top = clamp(to.y - (from.y - image.top) * factor,
    Math.max(selection.bottom - h, Math.min(0, view.height - h)), Math.min(selection.top, Math.max(0, view.height - h)));
  return { ...frame, zoom, image: { left, top, right: left + w, bottom: top + h } };
}
