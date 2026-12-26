// Zoom for viewers: pinch, double-tap and −/+ buttons.
//
// - ZoomableView scales whatever it holds (a photo, a bill with boxes) and
//   lets it be dragged around while zoomed.
// - usePinchZoom is for content that scrolls (PDF pages, a spreadsheet): the
//   pinch previews the new size, then the content is laid out again at that
//   zoom so it stays sharp and scrolls normally.
//
// Each detector sits in its own GestureHandlerRootView, so it also works in a
// Modal and on screens outside one.
import { Ionicons } from '@/components/ui/icon';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

export const clampZoom = (value: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, value)) * 100) / 100;

function limit(value: number, bound: number) {
  'worklet';
  return Math.max(-bound, Math.min(bound, value));
}

/** − 100% + : the percentage resets to 100%. */
export function ZoomControls({ zoom, min, max, step = 0.5, onZoom, style, label = 'zoom' }: { zoom: number; min: number; max: number; step?: number; onZoom: (zoom: number) => void; style?: StyleProp<ViewStyle>; label?: string }) {
  const percent = Math.round(zoom * 100);
  return (
    <View style={[styles.controls, style]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Zoom out ${label}`} disabled={zoom <= min} onPress={() => onZoom(clampZoom(zoom - step, min, max))} hitSlop={6} style={[styles.button, zoom <= min && styles.disabled]}>
        <Ionicons name="remove" size={22} color="#FFFFFF" />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Reset ${label}, now ${percent}%`} onPress={() => onZoom(clampZoom(1, min, max))} style={styles.percent}>
        <Text style={styles.text}>{percent}%</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Zoom in ${label}`} disabled={zoom >= max} onPress={() => onZoom(clampZoom(zoom + step, min, max))} hitSlop={6} style={[styles.button, zoom >= max && styles.disabled]}>
        <Ionicons name="add" size={22} color="#FFFFFF" />
      </Pressable>
    </View>
  );
}

/**
 * Pinch and double-tap for scrolling content laid out at `zoom`. While the
 * fingers move, `previewStyle` scales what is on screen; when they lift,
 * `onZoom` gets the new zoom.
 */
export function usePinchZoom({ zoom, min, max, onZoom }: { zoom: number; min: number; max: number; onZoom: (zoom: number) => void }) {
  const live = useSharedValue(1);
  const pinch = Gesture.Pinch().runOnJS(true)
    .onUpdate((event) => { live.value = Math.max(min / zoom, Math.min(max / zoom, event.scale)); })
    .onEnd(() => { const next = clampZoom(zoom * live.value, min, max); live.value = 1; if (next !== zoom) onZoom(next); })
    .onFinalize(() => { live.value = 1; });
  const doubleTap = Gesture.Tap().numberOfTaps(2).maxDistance(12).runOnJS(true)
    .onEnd((_event, success) => { if (success) onZoom(clampZoom(zoom > 1 ? 1 : 2, min, max)); });
  const previewStyle = useAnimatedStyle(() => ({ transform: [{ scale: live.value }] }));
  return { gesture: Gesture.Simultaneous(pinch, doubleTap), previewStyle };
}

/** Scrolling content with pinch-to-zoom and the −/+ buttons over it. */
export function PinchZoomArea({ zoom, min, max, step, onZoom, children, style, label }: { zoom: number; min: number; max: number; step?: number; onZoom: (zoom: number) => void; children: ReactNode; style?: StyleProp<ViewStyle>; label?: string }) {
  const { gesture, previewStyle } = usePinchZoom({ zoom, min, max, onZoom });
  return (
    <GestureHandlerRootView style={[styles.fill, style]}>
      <GestureDetector gesture={gesture}>
        <Animated.View collapsable={false} style={[styles.fill, previewStyle]}>{children}</Animated.View>
      </GestureDetector>
      <ZoomControls zoom={zoom} min={min} max={max} step={step} onZoom={onZoom} label={label} style={styles.floating} />
    </GestureHandlerRootView>
  );
}

/**
 * Pinch, drag and double-tap zoom for something drawn to fit the view.
 * `contentSize` is its natural size (a photo's pixels), used to stop the drag
 * at its edges; without it the content is taken to fill the view.
 */
export function ZoomableView({ children, contentSize, maxScale = 5, style, label = 'zoom' }: { children: ReactNode; contentSize?: { width: number; height: number } | null; maxScale?: number; style?: StyleProp<ViewStyle>; label?: string }) {
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [percent, setPercent] = useState(100);
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startScale = useSharedValue(1);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const panX = useSharedValue(0);
  const panY = useSharedValue(0);
  const fit = contentSize?.width && contentSize.height && viewport.width ? Math.min(viewport.width / contentSize.width, viewport.height / contentSize.height) : 0;
  const fittedWidth = fit ? contentSize!.width * fit : viewport.width;
  const fittedHeight = fit ? contentSize!.height * fit : viewport.height;
  const { width: viewWidth, height: viewHeight } = viewport;

  const zoomTo = (value: number) => {
    const next = clampZoom(value, 1, maxScale);
    scale.value = next;
    x.value = limit(x.value, Math.max(0, (fittedWidth * next - viewWidth) / 2));
    y.value = limit(y.value, Math.max(0, (fittedHeight * next - viewHeight) / 2));
    setPercent(Math.round(next * 100));
  };
  const pinch = Gesture.Pinch()
    .onStart(() => { startScale.value = scale.value; startX.value = x.value; startY.value = y.value; })
    .onUpdate((event) => {
      const next = Math.max(1, Math.min(maxScale, startScale.value * event.scale));
      const ratio = next / startScale.value;
      scale.value = next;
      // Keep the point between the fingers where it is.
      x.value = limit(startX.value * ratio + (event.focalX - viewWidth / 2) * (1 - ratio), Math.max(0, (fittedWidth * next - viewWidth) / 2));
      y.value = limit(startY.value * ratio + (event.focalY - viewHeight / 2) * (1 - ratio), Math.max(0, (fittedHeight * next - viewHeight) / 2));
    })
    .onFinalize(() => { scheduleOnRN(setPercent, Math.round(scale.value * 100)); });
  // One finger drags; two fingers belong to the pinch.
  const pan = Gesture.Pan().minDistance(8).maxPointers(1)
    .onStart(() => { panX.value = x.value; panY.value = y.value; })
    .onUpdate((event) => {
      if (scale.value <= 1.01) return;
      x.value = limit(panX.value + event.translationX, Math.max(0, (fittedWidth * scale.value - viewWidth) / 2));
      y.value = limit(panY.value + event.translationY, Math.max(0, (fittedHeight * scale.value - viewHeight) / 2));
    });
  const doubleTap = Gesture.Tap().numberOfTaps(2).maxDistance(12)
    .onEnd((event, success) => {
      if (!success) return;
      if (scale.value > 1.01) { scale.value = 1; x.value = 0; y.value = 0; scheduleOnRN(setPercent, 100); return; }
      const next = Math.min(2.5, maxScale);
      scale.value = next;
      x.value = limit((viewWidth / 2 - event.x) * (next - 1), Math.max(0, (fittedWidth * next - viewWidth) / 2));
      y.value = limit((viewHeight / 2 - event.y) * (next - 1), Math.max(0, (fittedHeight * next - viewHeight) / 2));
      scheduleOnRN(setPercent, Math.round(next * 100));
    });
  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));

  return (
    <GestureHandlerRootView style={[styles.fill, style]}>
      <GestureDetector gesture={Gesture.Simultaneous(pinch, pan, doubleTap)}>
        <View collapsable={false} style={styles.viewport} onLayout={(event) => setViewport({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}>
          <Animated.View style={[styles.fill, animatedStyle]}>{children}</Animated.View>
        </View>
      </GestureDetector>
      <ZoomControls zoom={percent / 100} min={1} max={maxScale} onZoom={zoomTo} label={label} style={styles.floating} />
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  viewport: { flex: 1, overflow: 'hidden' },
  floating: { position: 'absolute', right: 12, bottom: 12 },
  controls: { flexDirection: 'row', alignItems: 'center', borderRadius: 22, backgroundColor: 'rgba(17,17,17,0.72)', paddingHorizontal: 4 },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  percent: { minWidth: 56, height: 44, alignItems: 'center', justifyContent: 'center' },
  text: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  disabled: { opacity: 0.35 },
});
