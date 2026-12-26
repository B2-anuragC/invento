import { useEffect, useRef, useState } from 'react';
import { AppState, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { CameraView, type CameraType } from 'expo-camera';
import type { ImagePickerResult } from 'expo-image-picker';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSharedValue } from 'react-native-reanimated';
import { choosePictureSize } from '@/services/camera-size';
import { cameraZoomLabel, pinchedCameraZoom, stepCameraZoom } from '@/services/camera-zoom';

const canceled: ImagePickerResult = { canceled: true, assets: null };

export function InAppCamera({ onResult }: { onResult: (result: ImagePickerResult) => void }) {
  const camera = useRef<CameraView>(null);
  const mounted = useRef(true);
  const capturing = useRef(false);
  const resultHandler = useRef(onResult);
  // Kept current after each render, so the background listener calls the latest handler.
  useEffect(() => { resultHandler.current = onResult; }, [onResult]);
  const [facing, setFacing] = useState<CameraType>('back');
  const [ready, setReady] = useState(false);
  const [taking, setTaking] = useState(false);
  const [pictureSize, setPictureSize] = useState<string>();
  const [error, setError] = useState('');
  // The camera's own zoom: 0 is none, 1 is the most this camera can do.
  const [zoom, setZoom] = useState(0);
  const pinchStart = useSharedValue(0);
  const pinch = Gesture.Pinch().runOnJS(true)
    .onStart(() => { pinchStart.value = zoom; })
    .onUpdate((event) => { setZoom(pinchedCameraZoom(pinchStart.value, event.scale)); });
  useEffect(() => {
    mounted.current = true;
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background') resultHandler.current(canceled);
    });
    return () => { mounted.current = false; listener.remove(); };
  }, []);
  const prepare = async () => {
    try {
      const sizes = await camera.current?.getAvailablePictureSizesAsync();
      if (mounted.current) { setPictureSize(choosePictureSize(sizes ?? [])); setReady(true); }
    } catch {
      if (mounted.current) { setError('Could not prepare the camera. Close it and try again.'); setReady(false); }
    }
  };
  const takePhoto = async () => {
    if (!ready || capturing.current || !camera.current) return;
    capturing.current = true; setTaking(true); setError('');
    try {
      const photo = await camera.current.takePictureAsync({ quality: 0.8, base64: false, exif: false });
      if (!mounted.current) return;
      if (!photo) throw new Error('The camera did not return a photo.');
      resultHandler.current({ canceled: false, assets: [{ uri: photo.uri, width: photo.width, height: photo.height, mimeType: 'image/jpeg', fileName: 'camera-photo.jpg', type: 'image' }] });
    } catch {
      if (mounted.current) setError('Could not take the photo. Try again or close the camera.');
    } finally {
      capturing.current = false;
      if (mounted.current) setTaking(false);
    }
  };
  return <Modal visible animationType="slide" onRequestClose={() => onResult(canceled)}>
    <GestureHandlerRootView style={styles.screen}>
      <GestureDetector gesture={pinch}>
        <View collapsable={false} style={styles.camera}>
          <CameraView key={facing} ref={camera} style={styles.camera} facing={facing} mode="picture" zoom={zoom} pictureSize={pictureSize} onCameraReady={() => void prepare()} onMountError={() => { setReady(false); setError('Camera unavailable. Close it and check camera permissions.'); }} />
          <View style={styles.zoom}>
            <Pressable accessibilityRole="button" accessibilityLabel="Zoom out" disabled={zoom <= 0} onPress={() => setZoom(stepCameraZoom(zoom, -1))} style={[styles.zoomButton, zoom <= 0 && styles.disabled]}><Text style={styles.zoomSign}>−</Text></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Reset zoom, now ${cameraZoomLabel(zoom)}`} onPress={() => setZoom(0)} style={styles.zoomValue}><Text style={styles.text}>{cameraZoomLabel(zoom)}</Text></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Zoom in" disabled={zoom >= 1} onPress={() => setZoom(stepCameraZoom(zoom, 1))} style={[styles.zoomButton, zoom >= 1 && styles.disabled]}><Text style={styles.zoomSign}>+</Text></Pressable>
          </View>
          <Text style={styles.hint}>Pinch to zoom</Text>
        </View>
      </GestureDetector>
      <View style={styles.controls}>
        {error ? <Text accessibilityRole="alert" style={styles.text}>{error}</Text> : null}
        <View style={styles.row}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close camera" onPress={() => onResult(canceled)} style={styles.button}><Text style={styles.text}>Cancel</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Capture photo" disabled={!ready || taking} onPress={() => void takePhoto()} style={[styles.button, (!ready || taking) && styles.disabled]}><Text style={styles.text}>{taking ? 'Taking photo…' : !ready ? 'Starting camera…' : 'Capture photo'}</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Switch camera" disabled={!ready || taking} onPress={() => { setReady(false); setPictureSize(undefined); setError(''); setZoom(0); setFacing((value) => value === 'back' ? 'front' : 'back'); }} style={[styles.button, (!ready || taking) && styles.disabled]}><Text style={styles.text}>Flip</Text></Pressable>
        </View>
      </View>
    </GestureHandlerRootView>
  </Modal>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000000' }, camera: { flex: 1 },
  controls: { padding: 20, paddingBottom: 40, backgroundColor: '#111111', gap: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12 },
  button: { minHeight: 48, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 8, backgroundColor: '#176B50' },
  text: { color: '#FFFFFF', fontWeight: '700' }, disabled: { opacity: 0.5 },
  zoom: { position: 'absolute', bottom: 16, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', borderRadius: 24, backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 4 },
  zoomButton: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  zoomSign: { color: '#FFFFFF', fontSize: 24, fontWeight: '700' },
  zoomValue: { minWidth: 64, height: 48, alignItems: 'center', justifyContent: 'center' },
  hint: { position: 'absolute', top: 16, alignSelf: 'center', color: '#FFFFFF', fontSize: 12, backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, overflow: 'hidden' },
});
