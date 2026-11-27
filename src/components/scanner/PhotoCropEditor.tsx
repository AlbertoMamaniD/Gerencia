import { useEffect, useMemo, useRef, useState } from 'react';
import { GestureResponderEvent, Image, Modal, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText, Banner, Button, Icon, IconName } from '@/components/ui';
import type { ScanFeedback } from '@/hooks/useMeterScan';
import type { ImageCrop } from '@/services/ocr/prepareImage';
import { makeStyles, radius, spacing, touchTarget, useTheme } from '@/theme';
import {
  centerOf, createCropFrame, cropDragAt, fitPhoto, MAX_CROP_ZOOM, moveCrop, normalizedCrop, zoomPhoto,
} from './photoCropGeometry';
import type { CropDrag, CropFrame, Point, Size } from './photoCropGeometry';

interface PhotoCropEditorProps {
  photo: { uri: string; width: number; height: number };
  initialSelection: ImageCrop | null;
  onAnalyze: (selection?: ImageCrop) => void;
  onBack: () => void;
  feedback?: ScanFeedback | null;
  onDismissFeedback?: () => void;
}

interface CropGesture {
  frame: CropFrame;
  origin: Point;
  points: Point[];
  mode: CropDrag;
}

const ZOOM_STEP = 1.25;
const GRID_LINES = ['33.333%', '66.667%'] as const;
const CORNERS = [
  { top: 0, left: 0, borderTopWidth: 3, borderLeftWidth: 3 },
  { top: 0, right: 0, borderTopWidth: 3, borderRightWidth: 3 },
  { bottom: 0, left: 0, borderBottomWidth: 3, borderLeftWidth: 3 },
  { bottom: 0, right: 0, borderBottomWidth: 3, borderRightWidth: 3 },
] as const;

function boxStyle(box: ImageCrop) {
  return { left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top };
}

function pointsIn({ nativeEvent }: GestureResponderEvent): Point[] {
  const touches = nativeEvent.touches?.length ? Array.from(nativeEvent.touches).slice(0, 2) : [nativeEvent];
  return touches.map(touch => ({ x: touch.pageX ?? touch.locationX, y: touch.pageY ?? touch.locationY }))
    .filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y));
}

const midpoint = ([a, b]: Point[]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = ([a, b]: Point[]) => Math.hypot(a.x - b.x, a.y - b.y);
const difference = (to: Point, from: Point) => ({ x: to.x - from.x, y: to.y - from.y });

function IconControl({ label, icon, action, disabled = false }: {
  label: string; icon: IconName; action: () => void; disabled?: boolean;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={action}
      style={({ pressed }) => [styles.iconControl, pressed && styles.pressed, disabled && styles.disabled]}
    >
      <Icon name={icon} color={colors.text} size={22} />
    </Pressable>
  );
}

export function PhotoCropEditor({ photo, initialSelection, onAnalyze, onBack, feedback, onDismissFeedback }: PhotoCropEditorProps) {
  const styles = useStyles();
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 });
  const [photoSize, setPhotoSize] = useState<Size>({ width: photo.width, height: photo.height });
  const [frame, setFrame] = useState<CropFrame | null>(null);
  const current = useRef<CropFrame | null>(null);
  const active = useRef<CropGesture | null>(null);
  const fitted = useMemo(() => fitPhoto(viewport, photoSize), [viewport, photoSize]);

  const update = (next: CropFrame) => {
    current.current = next;
    setFrame(next);
  };

  useEffect(() => {
    if (!fitted) return;
    const previous = current.current ? normalizedCrop(current.current) : initialSelection ?? undefined;
    active.current = null;
    update(createCropFrame(fitted, previous));
  }, [fitted, initialSelection]);

  const startGesture = (base: CropFrame, origin: Point, points: Point[]) => {
    active.current = { frame: base, origin, points, mode: cropDragAt(base, difference(points[0], origin)) };
  };

  const grant = (event: GestureResponderEvent) => {
    if (!current.current) return;
    const points = pointsIn(event);
    if (!points.length) return;
    const { locationX, locationY, pageX, pageY } = event.nativeEvent;
    startGesture(current.current, { x: (pageX ?? locationX) - locationX, y: (pageY ?? locationY) - locationY }, points);
  };

  const move = (event: GestureResponderEvent) => {
    const gesture = active.current;
    if (!gesture || !current.current) return;
    const points = pointsIn(event);
    if (!points.length) return;
    if (points.length !== gesture.points.length) {
      startGesture(current.current, gesture.origin, points);
      return;
    }
    if (points.length === 1) {
      update(moveCrop(gesture.frame, viewport, gesture.mode, difference(points[0], gesture.points[0])));
      return;
    }
    const oldDistance = Math.max(1, distance(gesture.points));
    update(zoomPhoto(gesture.frame, viewport, gesture.frame.zoom * distance(points) / oldDistance,
      difference(midpoint(gesture.points), gesture.origin), difference(midpoint(points), gesture.origin)));
  };

  const zoom = (factor: number) => {
    if (current.current) {
      const base = current.current;
      update(zoomPhoto(base, viewport, base.zoom * factor, centerOf(base.selection)));
    }
  };

  const selection = frame?.selection;
  const reset = () => {
    if (fitted) {
      active.current = null;
      update(createCropFrame(fitted));
    }
  };

  return (
    <Modal visible onRequestClose={onBack} animationType="none">
      <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
        <View style={styles.editor} accessibilityViewIsModal>
          <View style={styles.toolbar}>
            <IconControl label="Volver" icon="arrow-left" action={onBack} />
            <AppText variant="h2" accessibilityRole="header" style={styles.title}>Recortar foto</AppText>
            <IconControl label="Restablecer recorte" icon="restore" action={reset} disabled={!frame} />
          </View>
          {feedback ? (
            <Banner tone={feedback.tone} title={feedback.title} message={feedback.message} onDismiss={onDismissFeedback} />
          ) : null}
          <View
            style={styles.preview}
            testID="crop-preview"
            onLayout={({ nativeEvent: { layout } }) => setViewport(old => old.width === layout.width && old.height === layout.height
              ? old : { width: layout.width, height: layout.height })}
          >
            <Image
              source={{ uri: photo.uri }}
              accessibilityLabel="Foto del medidor"
              resizeMode="contain"
              style={frame ? [styles.image, boxStyle(frame.image)] : StyleSheet.absoluteFill}
              onLoad={({ nativeEvent }) => {
                const size = nativeEvent?.source;
                if (size && size.width > 0 && size.height > 0) setPhotoSize(old => old.width === size.width && old.height === size.height
                  ? old : { width: size.width, height: size.height });
              }}
            />
            {selection ? (
              <>
                <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                  <View style={[styles.shade, { top: 0, left: 0, right: 0, height: selection.top }]} />
                  <View style={[styles.shade, { top: selection.bottom, bottom: 0, left: 0, right: 0 }]} />
                  <View style={[styles.shade, { left: 0, width: selection.left, top: selection.top, bottom: viewport.height - selection.bottom }]} />
                  <View style={[styles.shade, { left: selection.right, right: 0, top: selection.top, bottom: viewport.height - selection.bottom }]} />
                  <View testID="crop-frame" style={[styles.frame, boxStyle(selection)]}>
                    {GRID_LINES.map(position => (
                      <View key={position} style={[styles.verticalGrid, { left: position }]} />
                    ))}
                    {GRID_LINES.map(position => (
                      <View key={position} style={[styles.horizontalGrid, { top: position }]} />
                    ))}
                    {CORNERS.map((corner, index) => <View key={index} style={[styles.corner, corner]} />)}
                  </View>
                </View>
                <View
                  testID="crop-area"
                  style={[StyleSheet.absoluteFill, styles.gestureArea]}
                  onStartShouldSetResponder={() => true}
                  onResponderGrant={grant}
                  onTouchStart={(event) => {
                    if (active.current && current.current && pointsIn(event).length !== active.current.points.length) move(event);
                  }}
                  onResponderMove={move}
                  onResponderRelease={(event) => {
                    if (active.current?.points.length === 1) move(event);
                    active.current = null;
                  }}
                  onResponderTerminationRequest={() => false}
                  onResponderTerminate={() => { active.current = null; }}
                />
              </>
            ) : null}
          </View>
          <View style={styles.tools}>
            <AppText variant="small" tone="secondary" style={styles.tip}>Encuadra el visor y su unidad. Arrastra el marco o sus esquinas.</AppText>
            <View style={styles.zoomControls}>
              <IconControl label="Alejar foto" icon="minus" action={() => zoom(1 / ZOOM_STEP)} disabled={!frame || frame.zoom <= 1} />
              <AppText variant="small" tabular style={styles.zoomLabel}>{Math.round((frame?.zoom ?? 1) * 100)}%</AppText>
              <IconControl label="Acercar foto" icon="plus" action={() => zoom(ZOOM_STEP)} disabled={!frame || frame.zoom >= MAX_CROP_ZOOM} />
            </View>
          </View>
          <View style={styles.actions}>
            <Button label="Analizar recorte" icon="crop" disabled={!frame} onPress={() => { if (current.current) onAnalyze(normalizedCrop(current.current)); }} />
            <Button label="Analizar foto completa" variant="ghost" onPress={() => onAnalyze()} />
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const useStyles = makeStyles((theme) => ({
  screen: { flex: 1, backgroundColor: theme.colors.background },
  editor: { flex: 1, alignSelf: 'center', width: '100%', maxWidth: 760, paddingHorizontal: spacing.md, gap: spacing.sm },
  toolbar: { flexDirection: 'row', alignItems: 'center', minHeight: touchTarget + 4, gap: spacing.sm },
  title: { flex: 1, textAlign: 'center' },
  preview: { flex: 1, minHeight: 125, backgroundColor: '#101923', borderRadius: radius.md, overflow: 'hidden' },
  image: { position: 'absolute' },
  gestureArea: { touchAction: 'none' },
  shade: { position: 'absolute', backgroundColor: 'rgba(0, 0, 0, 0.58)' },
  frame: { position: 'absolute', borderColor: 'rgba(255,255,255,0.87)', borderWidth: 1 },
  corner: { position: 'absolute', borderColor: '#fff', width: 18, height: 18 },
  verticalGrid: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: 'rgba(255,255,255,0.35)' },
  horizontalGrid: { position: 'absolute', left: 0, right: 0, height: 1, backgroundColor: 'rgba(255,255,255,0.35)' },
  tools: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs },
  tip: { flex: 1, flexBasis: 135 },
  zoomControls: { flexDirection: 'row', alignItems: 'center' },
  zoomLabel: { minWidth: 42, textAlign: 'center' },
  iconControl: { width: touchTarget, height: touchTarget, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md },
  pressed: { backgroundColor: theme.colors.surfaceMuted },
  disabled: { opacity: 0.4 },
  actions: { gap: spacing.xs, paddingBottom: spacing.xs },
}));
