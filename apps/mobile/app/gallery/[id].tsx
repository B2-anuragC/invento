import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionButton, AppScreen, ConfirmationDialog } from '@/components/invento-ui';
import { ListHeader } from '@/components/screen-heading';
import { Ionicons } from '@/components/ui/icon';
import { deleteDriveFile, driveContentUrl, driveImageHeaders, getDriveFile } from '@/services/google-drive';
import type { DriveFile } from '@/services/google-drive-core';

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? '';

export default function GalleryFileScreen() {
  const params = useLocalSearchParams<{ id: string; name?: string; mimeType?: string; link?: string }>();
  const id = one(params.id);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [file, setFile] = useState<Pick<DriveFile, 'id' | 'name' | 'mimeType' | 'webViewLink'>>({ id, name: one(params.name), mimeType: one(params.mimeType), webViewLink: one(params.link) || undefined });
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [auth, details] = await Promise.all([driveImageHeaders(), file.name && file.mimeType ? Promise.resolve(null) : getDriveFile(id)]);
        if (!active) return;
        setHeaders(auth);
        if (details) setFile(details);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : 'Could not open this file.');
      }
    })();
    return () => { active = false; };
  }, [id, file.name, file.mimeType]);

  const remove = async () => {
    setConfirmDelete(false); setDeleting(true); setError('');
    try {
      await deleteDriveFile(id);
      router.back();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete the file.');
      setDeleting(false);
    }
  };

  const isImage = file.mimeType.startsWith('image/');
  const driveLink = file.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;

  return (
    <AppScreen>
      <View style={styles.header}><ListHeader title={file.name || 'File'} back backFallback="/(tabs)/gallery" /></View>
      <View style={styles.viewer}>
        {isImage && headers ? (
          <Image source={{ uri: driveContentUrl(id), headers }} style={StyleSheet.absoluteFill} contentFit="contain" transition={150} accessibilityLabel={file.name} />
        ) : !isImage && file.mimeType ? (
          <View style={styles.document}>
            <Ionicons name="document-text-outline" size={64} color="#A74737" />
            <Text style={styles.docName}>{file.name}</Text>
            <Text style={styles.meta}>PDF files open in Google Drive.</Text>
          </View>
        ) : !error ? <ActivityIndicator color="#FFFFFF" /> : null}
      </View>
      <View style={[styles.actions, { paddingBottom: 16 + insets.bottom }]}>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <ActionButton title="Open in Google Drive" onPress={() => void Linking.openURL(driveLink)} fullWidth />
        <ActionButton title={deleting ? 'Deleting…' : 'Delete from Drive'} variant="secondary" onPress={() => setConfirmDelete(true)} disabled={deleting} fullWidth />
      </View>
      <ConfirmationDialog
        visible={confirmDelete}
        title="Delete this file?"
        message={`“${file.name || 'This file'}” is moved to the bin in your Google Drive.`}
        confirmLabel="Delete"
        danger
        onConfirm={() => void remove()}
        onCancel={() => setConfirmDelete(false)}
      />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16 },
  viewer: { flex: 1, backgroundColor: '#111111', alignItems: 'center', justifyContent: 'center' },
  document: { alignItems: 'center', gap: 10, padding: 24 },
  docName: { color: '#FFFFFF', fontSize: 16, fontWeight: '700', textAlign: 'center' },
  meta: { color: '#C9CFCC', fontSize: 13 },
  actions: { padding: 16, gap: 10, backgroundColor: '#FFFFFF' },
  error: { color: '#A74737', fontSize: 13 },
});
