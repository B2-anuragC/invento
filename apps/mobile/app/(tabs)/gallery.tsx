import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Modal, Pressable, RefreshControl, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import type { ImagePickerResult } from 'expo-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionButton, AppScreen, appColors } from '@/components/invento-ui';
import { HeaderIconButton, ListHeader } from '@/components/screen-heading';
import { Ionicons } from '@/components/ui/icon';
import { InAppCamera } from '@/components/in-app-camera';
import { CameraAccessPrompt, useCameraAccess } from '@/components/barcode-scanner';
import { DriveAccountCard, useDriveAccount } from '@/components/drive-account-card';
import { connectDrive, disconnectDrive, driveAvailable, driveImageHeaders, listDriveFiles, uploadQueue } from '@/services/google-drive';
import { DriveRequestError } from '@/services/drive-upload-queue';
import { galleryFileKind, SHEET_MIME_TYPES, type DriveFile } from '@/services/google-drive-core';
import type { IncomingFile, QueuedUpload } from '@/services/drive-upload-queue';

type Tile = { key: string; kind: 'drive'; file: DriveFile } | { key: string; kind: 'queued'; item: QueuedUpload };

export default function GalleryScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const columns = width >= 700 ? 5 : 3;
  const tileSize = Math.floor((width - 16 * 2 - 8 * (columns - 1)) / columns);
  const { account, checking } = useDriveAccount();
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [nextPage, setNextPage] = useState<string | undefined>();
  const [queued, setQueued] = useState<QueuedUpload[]>([]);
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  // An expired Google sign-in (401) is fixed only by connecting again: offer it here.
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [notice, setNotice] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraRefused, setCameraRefused] = useState(false);
  const camera = useCameraAccess('photo');
  const loadId = useRef(0);

  useEffect(() => {
    void uploadQueue.list().then(setQueued);
    return uploadQueue.subscribe(setQueued);
  }, []);

  const load = useCallback(async (mode: 'first' | 'refresh' = 'first') => {
    if (!account) { setFiles([]); setNextPage(undefined); return; }
    const id = ++loadId.current;
    if (mode === 'refresh') setRefreshing(true); else setLoading(true);
    setError(''); setNeedsReconnect(false); setLoadFailed(false);
    try {
      const drained = await uploadQueue.drain();
      if (drained.uploaded.length) setNotice(`${drained.uploaded.length} file${drained.uploaded.length === 1 ? '' : 's'} saved to Google Drive.`);
      const [page, auth] = await Promise.all([listDriveFiles(), driveImageHeaders()]);
      if (id !== loadId.current) return;
      setFiles(page.files); setNextPage(page.nextPageToken); setHeaders(auth);
    } catch (cause) {
      if (id === loadId.current) {
        setError(cause instanceof Error ? cause.message : 'Could not load the gallery.');
        setNeedsReconnect(cause instanceof DriveRequestError && cause.status === 401);
        setLoadFailed(true);
      }
    } finally {
      if (id === loadId.current) { setLoading(false); setRefreshing(false); }
    }
  }, [account]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const reconnect = async () => {
    if (reconnecting) return;
    setReconnecting(true);
    try {
      await disconnectDrive();
      setError(''); setNeedsReconnect(false);
      await connectDrive();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not connect Google Drive.');
    } finally {
      setReconnecting(false);
    }
  };

  const loadMore = async () => {
    if (!nextPage || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await listDriveFiles(nextPage);
      setFiles((current) => [...current, ...page.files.filter((file) => !current.some((known) => known.id === file.id))]);
      setNextPage(page.nextPageToken);
    } catch { /* pull to refresh retries */ }
    finally { setLoadingMore(false); }
  };

  const addFiles = async (incoming: IncomingFile[]) => {
    if (!incoming.length) return;
    setError(''); setNotice('');
    const result = await uploadQueue.add(incoming);
    if (result.skipped.length) setError(result.skipped.map((skip) => `${skip.name}: ${skip.reason}`).join('\n'));
    if (!result.added.length) return;
    if (!account) { setNotice('Saved on this phone. Connect Google Drive to upload.'); return; }
    setNotice(`Saving ${result.added.length} file${result.added.length === 1 ? '' : 's'} to Google Drive…`);
    await load();
  };

  const pickPhotos = async () => {
    setAddOpen(false);
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 20, quality: 1 });
    if (result.canceled) return;
    await addFiles(result.assets.map((asset) => ({ uri: asset.uri, name: asset.fileName, mimeType: asset.mimeType ?? 'image/jpeg', size: asset.fileSize })));
  };
  const pickDocuments = async () => {
    setAddOpen(false);
    const result = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/*', ...SHEET_MIME_TYPES, 'text/comma-separated-values'], multiple: true, copyToCacheDirectory: true });
    if (result.canceled) return;
    await addFiles(result.assets.map((asset) => ({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType, size: asset.size })));
  };
  const takePhoto = async () => {
    setAddOpen(false); setCameraRefused(false);
    const allowed = camera.permission?.granted || (await camera.requestPermission()).granted;
    if (!allowed) { setCameraRefused(true); return; }
    setCameraOpen(true);
  };
  const photoTaken = (result: ImagePickerResult) => {
    setCameraOpen(false);
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    void addFiles([{ uri: asset.uri, name: null, mimeType: asset.mimeType ?? 'image/jpeg', size: asset.fileSize }]);
  };

  const queuedAction = (item: QueuedUpload) => {
    Alert.alert(item.name, item.lastError ? `Not uploaded yet: ${item.lastError}` : 'Waiting to upload to Google Drive.', [
      { text: 'Remove', style: 'destructive', onPress: () => void uploadQueue.remove(item.id) },
      ...(item.failed ? [{ text: 'Try again', onPress: () => void uploadQueue.retry(item.id).then(() => load()) }] : account ? [{ text: 'Upload now', onPress: () => void load() }] : []),
      { text: 'Close', style: 'cancel' as const },
    ]);
  };

  const tiles = useMemo<Tile[]>(() => [
    ...queued.map((item) => ({ key: `q-${item.id}`, kind: 'queued' as const, item })),
    ...files.map((file) => ({ key: file.id, kind: 'drive' as const, file })),
  ], [queued, files]);

  if (!driveAvailable) {
    return <AppScreen><View style={styles.padded}>
      <ListHeader title="Gallery" />
      <Text style={styles.body}>The Gallery saves photos, PDFs and spreadsheets to your Google Drive. It is available in the Invento Android app.</Text>
    </View></AppScreen>;
  }

  const renderTile = ({ item: tile }: { item: Tile }) => {
    const size = { width: tileSize, height: tileSize };
    if (tile.kind === 'queued') {
      const { item } = tile;
      return (
        <Pressable accessibilityRole="button" accessibilityLabel={`${item.name}, ${item.failed ? 'upload failed' : 'waiting to upload'}`} onPress={() => queuedAction(item)} style={[styles.tile, size]}>
          {item.mimeType.startsWith('image/') ? <Image source={{ uri: item.localUri }} style={StyleSheet.absoluteFill} contentFit="cover" /> : <DocumentFace name={item.name} mimeType={item.mimeType} />}
          <View style={[styles.badge, item.failed ? styles.badgeFailed : styles.badgeWaiting]}>
            <Ionicons name={item.failed ? 'alert-circle' : 'time-outline'} size={12} color="#FFFFFF" />
            <Text style={styles.badgeText}>{item.failed ? 'Failed' : 'Waiting'}</Text>
          </View>
        </Pressable>
      );
    }
    const { file } = tile;
    const kind = galleryFileKind(file.mimeType);
    const isImage = kind === 'image';
    const label = isImage ? 'Photo' : kind === 'pdf' ? 'PDF' : 'Spreadsheet';
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label} ${file.name}`}
        onPress={() => router.push({ pathname: '/gallery/[id]', params: { id: file.id, name: file.name, mimeType: file.mimeType, link: file.webViewLink ?? '' } })}
        style={[styles.tile, size]}
      >
        {file.thumbnailLink && headers ? (
          <Image source={{ uri: file.thumbnailLink, headers }} style={StyleSheet.absoluteFill} contentFit="cover" recyclingKey={file.id} transition={150} />
        ) : isImage ? <View style={styles.placeholder}><Ionicons name="image-outline" size={28} color={appColors.muted} /></View> : <DocumentFace name={file.name} mimeType={file.mimeType} />}
        {!isImage && file.thumbnailLink ? <View style={[styles.badge, kind === 'sheet' ? styles.badgeSheet : styles.badgePdf]}><Text style={styles.badgeText}>{kind === 'sheet' ? sheetLabel(file.mimeType) : 'PDF'}</Text></View> : null}
      </Pressable>
    );
  };

  return (
    <AppScreen>
      <View style={styles.header}>
        <ListHeader
          title="Gallery"
          actions={<HeaderIconButton icon="add" label="Add photo or file" text="Add" variant="primary" onPress={() => setAddOpen(true)} />}
        />
      </View>
      <FlatList
        data={account ? tiles : queued.map((item) => ({ key: `q-${item.id}`, kind: 'queued' as const, item }))}
        key={columns}
        numColumns={columns}
        keyExtractor={(tile) => tile.key}
        renderItem={renderTile}
        columnWrapperStyle={styles.row}
        contentContainerStyle={[styles.list, { paddingBottom: 24 + insets.bottom }]}
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.6}
        refreshControl={account ? <RefreshControl refreshing={refreshing} onRefresh={() => void load('refresh')} colors={[appColors.primary]} /> : undefined}
        ListHeaderComponent={
          <View style={styles.top}>
            <DriveAccountCard account={account} checking={checking} compact />
            {cameraRefused && camera.access.state !== 'granted' ? <CameraAccessPrompt {...camera} /> : null}
            {notice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text> : null}
            {/* With the Reconnect button right here, the error need not say where else to go. */}
            {error ? <Text accessibilityRole="alert" style={styles.error}>{needsReconnect && account ? 'Google Drive needs you to sign in again.' : error}</Text> : null}
            {needsReconnect && account ? <ActionButton title={reconnecting ? 'Reconnecting…' : 'Reconnect Google Drive'} variant="secondary" onPress={() => void reconnect()} disabled={reconnecting} fullWidth /> : null}
            {!account && queued.length ? <Text style={styles.meta}>{queued.length} file{queued.length === 1 ? ' is' : 's are'} waiting on this phone and will upload once Google Drive is connected.</Text> : null}
          </View>
        }
        ListEmptyComponent={account ? (loading ? <ActivityIndicator style={styles.empty} color={appColors.primary} /> : loadFailed ? (
          // The files could not be read: "No files yet" would be wrong.
          <View style={styles.empty}>
            <Ionicons name="cloud-offline-outline" size={40} color={appColors.muted} />
            <Text style={styles.meta}>Your files could not be loaded. {needsReconnect ? 'Reconnect above,' : 'Pull down to try again,'} and they will show here.</Text>
          </View>
        ) : (
          <View style={styles.empty}>
            <Ionicons name="images-outline" size={40} color={appColors.muted} />
            <Text style={styles.label}>No files yet</Text>
            <Text style={styles.meta}>Tap Add to take a photo or choose a file, or share photos, PDFs and spreadsheets to Invento from any app.</Text>
          </View>
        )) : undefined}
        ListFooterComponent={loadingMore ? <ActivityIndicator color={appColors.primary} /> : undefined}
      />

      <Modal visible={addOpen} transparent animationType="slide" statusBarTranslucent onRequestClose={() => setAddOpen(false)}>
        <View style={styles.backdrop}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={() => setAddOpen(false)} />
          <View style={[styles.sheet, { paddingBottom: 16 + insets.bottom }]}>
            <Text accessibilityRole="header" style={styles.sheetTitle}>Add to Gallery</Text>
            <SheetOption icon="camera-outline" label="Take photo" onPress={() => void takePhoto()} />
            <SheetOption icon="images-outline" label="Choose photos" onPress={() => void pickPhotos()} />
            <SheetOption icon="document-outline" label="Choose PDF, Excel or CSV" onPress={() => void pickDocuments()} />
          </View>
        </View>
      </Modal>
      {cameraOpen ? <InAppCamera onResult={photoTaken} /> : null}
    </AppScreen>
  );
}

const sheetLabel = (mimeType: string) => (mimeType === 'text/csv' ? 'CSV' : 'Excel');

function DocumentFace({ name, mimeType }: { name: string; mimeType: string }) {
  const sheet = galleryFileKind(mimeType) === 'sheet';
  return (
    <View style={styles.placeholder}>
      <Ionicons name={sheet ? 'grid-outline' : 'document-text-outline'} size={30} color={sheet ? '#1D6F42' : '#A74737'} />
      {sheet ? <Text style={styles.docType}>{sheetLabel(mimeType)}</Text> : null}
      <Text numberOfLines={2} style={styles.docName}>{name}</Text>
    </View>
  );
}

function SheetOption({ icon, label, onPress }: { icon: 'camera-outline' | 'images-outline' | 'document-outline'; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.option, pressed && { opacity: 0.7 }]}>
      <Ionicons name={icon} size={22} color={appColors.primary} />
      <Text style={styles.optionText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  padded: { padding: 16, gap: 12 },
  header: { paddingHorizontal: 16 },
  list: { paddingHorizontal: 16, gap: 8 },
  row: { gap: 8 },
  top: { gap: 10, marginBottom: 6 },
  tile: { borderRadius: 8, overflow: 'hidden', backgroundColor: '#E9ECEA' },
  placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 6, gap: 4 },
  docName: { fontSize: 11, color: appColors.text, textAlign: 'center' },
  badge: { position: 'absolute', left: 4, bottom: 4, flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 10, paddingHorizontal: 6, paddingVertical: 2 },
  badgeWaiting: { backgroundColor: 'rgba(17,24,39,0.75)' },
  badgeFailed: { backgroundColor: '#B42318' },
  badgePdf: { backgroundColor: '#A74737' },
  badgeSheet: { backgroundColor: '#1D6F42' },
  docType: { fontSize: 10, fontWeight: '700', color: '#1D6F42' },
  badgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 48, paddingHorizontal: 24 },
  label: { fontSize: 16, fontWeight: '700', color: appColors.text },
  meta: { fontSize: 13, color: appColors.muted, textAlign: 'center' },
  body: { fontSize: 14, lineHeight: 20, color: appColors.muted },
  notice: { color: appColors.primaryDeep, backgroundColor: '#EDF4F0', padding: 10, borderRadius: 8, fontSize: 13 },
  error: { color: '#A74737', fontSize: 13 },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { backgroundColor: '#FFFFFF', borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16, gap: 4 },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: appColors.text, marginBottom: 8 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52, paddingHorizontal: 4 },
  optionText: { fontSize: 16, color: appColors.text },
});
