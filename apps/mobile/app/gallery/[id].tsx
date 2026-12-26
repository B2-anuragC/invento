import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionButton, AppScreen, ConfirmationDialog } from '@/components/invento-ui';
import { HeaderIconButton, ListHeader } from '@/components/screen-heading';
import { PdfPreview } from '@/components/pdf-preview';
import { SheetPreview } from '@/components/sheet-preview';
import { WhatsappContactPicker } from '@/components/whatsapp-contact-picker';
import { ZoomableView } from '@/components/zoom';
import { deleteDriveFile, driveContentUrl, driveImageHeaders, getDriveFile } from '@/services/google-drive';
import { galleryFileKind, type DriveFile } from '@/services/google-drive-core';
import { downloadDriveFile, installedWhatsapp, openInAnotherApp, openWithAvailable, pdfPreviewAvailable, sendOnWhatsapp, shareElsewhere, type WhatsappApp } from '@/services/gallery-share';
import type { WhatsappContact } from '@/services/whatsapp-contacts';

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? '';

/** Asks which WhatsApp to use when both WhatsApp and WhatsApp Business are installed. */
function chooseWhatsapp(apps: WhatsappApp[]): Promise<WhatsappApp | null> {
  if (apps.length <= 1) return Promise.resolve(apps[0] ?? null);
  return new Promise((resolve) => {
    Alert.alert('Send with', undefined, [
      ...apps.map((app) => ({ text: app.label, onPress: () => resolve(app) })),
      { text: 'Cancel', style: 'cancel' as const, onPress: () => resolve(null) },
    ], { cancelable: true, onDismiss: () => resolve(null) });
  });
}

export default function GalleryFileScreen() {
  const params = useLocalSearchParams<{ id: string; name?: string; mimeType?: string; link?: string }>();
  const id = one(params.id);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [file, setFile] = useState<Pick<DriveFile, 'id' | 'name' | 'mimeType' | 'webViewLink'>>({ id, name: one(params.name), mimeType: one(params.mimeType), webViewLink: one(params.link) || undefined });
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);
  const [localUri, setLocalUri] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const kind = galleryFileKind(file.mimeType);
  const needsCopy = kind === 'sheet' || (kind === 'pdf' && pdfPreviewAvailable());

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

  /** The file on the phone, downloaded the first time it is needed. */
  const copy = useCallback(async () => {
    if (localUri) return localUri;
    const uri = await downloadDriveFile({ id, name: file.name || 'file' });
    if (mounted.current) setLocalUri(uri);
    return uri;
  }, [id, file.name, localUri]);

  useEffect(() => {
    if (!needsCopy || !file.name || localUri) return;
    copy().catch((cause) => { if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not download the file.'); });
  }, [needsCopy, file.name, localUri, copy]);

  const shareOther = async () => {
    setError(''); setBusy('Preparing…');
    try { await shareElsewhere(await copy(), file.mimeType, file.name); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not share the file.'); }
    finally { if (mounted.current) setBusy(''); }
  };

  const openElsewhere = async () => {
    setError(''); setBusy('Preparing…');
    try { await openInAnotherApp(await copy(), file.mimeType, file.name); }
    catch (cause) {
      const code = typeof cause === 'object' && cause && 'code' in cause ? (cause as { code: unknown }).code : null;
      setError(code === 'ERR_NO_APP' ? 'No app on this phone can open this file. Install one, or open it in Google Drive.' : cause instanceof Error ? cause.message : 'Could not open the file in another app.');
    }
    finally { if (mounted.current) setBusy(''); }
  };

  const openPicker = () => {
    if (!installedWhatsapp().length) {
      Alert.alert('WhatsApp is not installed', 'Install WhatsApp or WhatsApp Business on this phone to send files to a chat, or share the file another way.', [
        { text: 'Share another way', onPress: () => void shareOther() },
        { text: 'Close', style: 'cancel' },
      ]);
      return;
    }
    setPickerOpen(true);
  };

  const sendTo = async (contact: WhatsappContact) => {
    setPickerOpen(false); setError('');
    const app = await chooseWhatsapp(installedWhatsapp());
    if (!app) return;
    setBusy(`Preparing for ${contact.name}…`);
    try {
      await sendOnWhatsapp(await copy(), file.mimeType, contact.number, app.package);
    } catch (cause) {
      setError(`${cause instanceof Error ? cause.message : 'Could not open WhatsApp.'} Use Share to pick the chat yourself.`);
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const remove = async () => {
    setConfirmDelete(false); setBusy('Deleting…'); setError('');
    try {
      await deleteDriveFile(id);
      router.back();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete the file.');
      setBusy('');
    }
  };

  const driveLink = file.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;
  const preview = (() => {
    if (kind === 'image') return headers ? (
      <ZoomableView contentSize={imageSize} label="photo">
        <Image source={{ uri: driveContentUrl(id), headers }} style={StyleSheet.absoluteFill} contentFit="contain" transition={150} accessibilityLabel={file.name} onLoad={(event) => setImageSize({ width: event.source.width, height: event.source.height })} />
      </ZoomableView>
    ) : null;
    if (kind === 'pdf' && !pdfPreviewAvailable()) return <Text style={styles.light}>PDF preview needs the latest Invento app build. Open it in Google Drive instead.</Text>;
    if (kind && localUri) return kind === 'pdf' ? <PdfPreview key={localUri} uri={localUri} name={file.name} /> : <SheetPreview key={localUri} uri={localUri} mimeType={file.mimeType} />;
    if (kind === null && file.mimeType) return <Text style={styles.light}>This kind of file has no preview. Open it in Google Drive.</Text>;
    return null;
  })();

  return (
    <AppScreen>
      <View style={styles.header}>
        <ListHeader
          title={file.name || 'File'}
          back
          backFallback="/(tabs)/gallery"
          actions={<>
            {openWithAvailable() ? <HeaderIconButton icon="apps-outline" label="Open in another app" onPress={() => void openElsewhere()} disabled={!!busy || !file.name} /> : null}
            <HeaderIconButton icon="open-outline" label="Open in Google Drive" onPress={() => void Linking.openURL(driveLink)} />
            <HeaderIconButton icon="trash-outline" label="Delete from Drive" onPress={() => setConfirmDelete(true)} disabled={!!busy} />
          </>}
        />
      </View>
      <View style={[styles.viewer, kind === 'sheet' && styles.sheetViewer]}>
        {preview ?? (!error ? <ActivityIndicator color={kind === 'sheet' ? '#176B50' : '#FFFFFF'} /> : null)}
      </View>
      <View style={[styles.actions, { paddingBottom: 16 + insets.bottom }]}>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        {busy ? <Text accessibilityLiveRegion="polite" style={styles.busy}>{busy}</Text> : null}
        <View style={styles.buttons}>
          <View style={styles.grow}><ActionButton title="Send on WhatsApp" onPress={openPicker} disabled={!!busy || !file.name} fullWidth /></View>
          <ActionButton title="Share" variant="secondary" onPress={() => void shareOther()} disabled={!!busy || !file.name} />
        </View>
      </View>
      <WhatsappContactPicker visible={pickerOpen} fileName={file.name} onPick={(contact) => void sendTo(contact)} onClose={() => setPickerOpen(false)} />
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
  viewer: { flex: 1, backgroundColor: '#111111', alignItems: 'stretch', justifyContent: 'center' },
  sheetViewer: { backgroundColor: '#FFFFFF' },
  light: { color: '#C9CFCC', fontSize: 14, textAlign: 'center', padding: 24 },
  actions: { padding: 16, gap: 10, backgroundColor: '#FFFFFF', borderTopWidth: 1, borderTopColor: '#E2E2E2' },
  buttons: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  grow: { flex: 1 },
  busy: { color: '#104D3A', fontSize: 13 },
  error: { color: '#A74737', fontSize: 13 },
});
