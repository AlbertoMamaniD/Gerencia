import { useRef, useState } from 'react';
import { GestureResponderEvent, Image, StyleSheet, View } from 'react-native';
import { Button, SectionHeader } from '@/components/ui';
import type { ImageCrop } from '@/services/ocr/prepareImage';
import { makeStyles, radius, spacing } from '@/theme';

interface PhotoCropEditorProps {
  photo: { uri: string; width: number; height: number };
  initialSelection: ImageCrop | null;
  onAnalyze: (selection?: ImageCrop) => void;
  onBack: () => void;
}

const clamp = (value: number) => Math.max(0, Math.min(1, value));

export function PhotoCropEditor({ photo, initialSelection, onAnalyze, onBack }: PhotoCropEditorProps) {
  const styles = useStyles();
  const [canvas, setCanvas] = useState({ width: 0, height: 0 });
  const [image, setImage] = useState({ width: photo.width, height: photo.height });
  const [crop, setCrop] = useState(initialSelection);
  const start = useRef<{ x: number; y: number } | null>(null);

  const scale = image.width && image.height ? Math.min(canvas.width / image.width, canvas.height / image.height) : 0;
  const width = image.width * scale;
  const height = image.height * scale;
  const point = ({ nativeEvent }: GestureResponderEvent) => ({
    x: clamp(nativeEvent.locationX / width),
    y: clamp(nativeEvent.locationY / height),
  });

  const updateCrop = (event: GestureResponderEvent) => {
    if (!start.current) return;
    const { x, y } = point(event);
    const left = Math.min(x, start.current.x);
    const top = Math.min(y, start.current.y);
    const right = Math.max(x, start.current.x);
    const bottom = Math.max(y, start.current.y);
    if ((right - left) * width >= 16 && (bottom - top) * height >= 12) {
      setCrop({ top, left, bottom, right });
    }
  };

  const selected = crop ? {
    left: crop.left * width,
    top: crop.top * height,
    width: (crop.right - crop.left) * width,
    height: (crop.bottom - crop.top) * height,
  } : null;

  return (
    <>
      <SectionHeader title="Ajusta la foto" description="Traza un recuadro que incluya los números del visor y su unidad." />
      <View
        testID="crop-preview"
        style={styles.preview}
        onLayout={({ nativeEvent: { layout } }) => setCanvas({ width: layout.width, height: layout.height })}
      >
        <Image
          source={{ uri: photo.uri }}
          resizeMode="contain"
          style={styles.image}
          accessibilityLabel="Foto del medidor"
          onLoad={(event) => {
            const size = event.nativeEvent?.source;
            if (size && size.width > 0 && size.height > 0) setImage({ width: size.width, height: size.height });
          }}
        />
        {width > 0 && height > 0 ? (
          <View
            testID="crop-area"
            style={[styles.area, { width, height, left: (canvas.width - width) / 2, top: (canvas.height - height) / 2 }]}
            onStartShouldSetResponder={() => true}
            onResponderGrant={(event) => { start.current = point(event); }}
            onResponderMove={updateCrop}
            onResponderRelease={(event) => { updateCrop(event); start.current = null; }}
            onResponderTerminate={() => { start.current = null; }}
          >
            {selected ? (
              <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                <View style={[styles.shade, { left: 0, right: 0, top: 0, height: selected.top }]} />
                <View style={[styles.shade, { left: 0, right: 0, top: selected.top + selected.height, bottom: 0 }]} />
                <View style={[styles.shade, { left: 0, width: selected.left, top: selected.top, height: selected.height }]} />
                <View style={[styles.shade, { left: selected.left + selected.width, right: 0, top: selected.top, height: selected.height }]} />
                <View style={[styles.selection, selected]} />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      <View style={styles.actions}>
        {crop ? <Button label="Analizar recorte" icon="crop" onPress={() => onAnalyze(crop)} /> : null}
        <Button label="Analizar foto completa" variant={crop ? 'secondary' : 'primary'} onPress={() => onAnalyze()} />
        <Button label="Volver" variant="ghost" onPress={onBack} />
      </View>
    </>
  );
}

const useStyles = makeStyles((theme) => ({
  preview: {
    height: 308,
    overflow: 'hidden',
    borderRadius: radius.md,
    backgroundColor: theme.colors.surfaceMuted,
  },
  image: { width: '100%', height: '100%' },
  area: { position: 'absolute', touchAction: 'none' },
  shade: { position: 'absolute', backgroundColor: 'rgba(0, 0, 0, 0.57)' },
  selection: { position: 'absolute', borderColor: '#FFFFFF', borderWidth: 2 },
  actions: { gap: spacing.sm },
}));
