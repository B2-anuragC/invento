// "Share → Invento" from the phone's camera, gallery, WhatsApp or any app:
// shared photos and PDF files are kept on the phone and uploaded to the
// person's Google Drive, then the Gallery tab opens. Also uploads waiting
// files when the app starts, comes back to the front, and every sync interval.
import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { useShareIntent } from 'expo-share-intent';
import { driveAvailable, uploadQueue } from '@/services/google-drive';
import { SYNC_INTERVAL_MS } from '@/services/sync-schedule';

export function ShareToGallery() {
  const router = useRouter();
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent({ resetOnBackground: true, disabled: !driveAvailable });
  const [message, setMessage] = useState('');
  const handling = useRef(false);

  useEffect(() => {
    if (!driveAvailable) return;
    void uploadQueue.drain();
    const listener = AppState.addEventListener('change', (state) => { if (state === 'active') void uploadQueue.drain(); });
    const timer = setInterval(() => { void uploadQueue.drain(); }, SYNC_INTERVAL_MS);
    return () => { listener.remove(); clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!hasShareIntent || handling.current) return;
    const files = shareIntent.files ?? [];
    if (!files.length) { resetShareIntent(); return; }
    handling.current = true;
    void (async () => {
      try {
        const result = await uploadQueue.add(files.map((file) => ({ uri: file.path, name: file.fileName, mimeType: file.mimeType, size: file.size })));
        const count = result.added.length;
        setMessage(count
          ? `Saving ${count} file${count === 1 ? '' : 's'} to Google Drive…${result.skipped.length ? ` ${result.skipped.length} skipped (only photos, PDF, Excel and CSV files up to 20 MB).` : ''}`
          : 'Only photos, PDF, Excel and CSV files up to 20 MB can be saved to the Gallery.');
        if (count) {
          router.navigate('/(tabs)/gallery');
          const drained = await uploadQueue.drain();
          if (drained.stopped) setMessage(`${drained.waiting} file${drained.waiting === 1 ? '' : 's'} saved on this phone. They upload when Google Drive is connected and online.`);
          else setMessage(`${drained.uploaded.length} file${drained.uploaded.length === 1 ? '' : 's'} saved to Google Drive.`);
        }
      } catch {
        setMessage('Could not save the shared files.');
      } finally {
        resetShareIntent();
        handling.current = false;
      }
    })();
  }, [hasShareIntent, shareIntent, resetShareIntent, router]);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 6000);
    return () => clearTimeout(timer);
  }, [message]);

  if (!message) return null;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${message} Dismiss`} accessibilityLiveRegion="polite" onPress={() => setMessage('')} style={styles.banner}>
      <Text style={styles.text}>{message}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: { backgroundColor: '#EDF4F0', paddingHorizontal: 12, paddingVertical: 10, minHeight: 44, justifyContent: 'center' },
  text: { color: '#104D3A', fontSize: 13 },
});
