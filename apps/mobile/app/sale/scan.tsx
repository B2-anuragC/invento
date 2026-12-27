import type { ScrollViewInstance } from 'react-native';
import { BackButton } from '@/components/back-button';
import { BillScanPreview, STATUS_COLOR, type PreviewLine } from '@/components/bill-scan-preview';
import { CameraPhoto } from '@/components/camera-photo';
import { FormError } from '@/components/form-error';
import { ActionButton, AppScreen, ConfirmationDialog, formatUnitLabel } from '@/components/invento-ui';
import { NewProductSheet, ProductPickerSheet } from '@/components/scan-line-editor';
import { StoredImage } from '@/components/stored-image';
import { Ionicons } from '@/components/ui/icon';
import { ApiError, appSession, fetchProductAliases, fetchProducts, scanSaleBill, type ProductRecord } from '@/services/api';
import { assignProduct, blockingLines, initialReviewLines, rematchUnpicked, reviewLineError, reviewStatus, learnedAliasesFrom, toQuickLines, type ReviewLine, type ReviewStatus } from '@/services/bill-scan';
import { fileSource, storePickedFile } from '@/services/file-storage';
import { formatMoney } from '@/services/format';
import { usePermissions } from '@/services/permissions';
import { isDeviceOnly } from '@/services/runtime-mode';
import { loadBillScanSettings, scansOnDevice, type BillScanSettings } from '@/services/bill-scan-settings';
import { scanBillOnDevice } from '@/services/gemini-scan';
import { sendScannedBill } from '@/services/scan-handoff';
import { linesTotalMismatch, type SaleBillScan } from '@invento/shared';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { useNavigation, usePreventRemove } from 'expo-router/react-navigation';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, LayoutAnimation, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';

type Phase = 'capture' | 'reading' | 'review';

const PHOTO_STRIP = 110;
const STATUS_TEXT: Record<ReviewStatus, string> = { ready: 'Matched', check: 'Check this', pick: 'Choose product', fix: 'Fix value', removed: 'Removed' };

const PRODUCTS_FAILED = 'Could not load your products, so lines can’t be matched to them.';

function scanError(cause: unknown): string {
  if (cause instanceof ApiError) return cause.message;
  if (cause instanceof TypeError || (cause instanceof Error && /network|fetch/i.test(cause.message))) return 'Scanning needs an internet connection. Connect and try again.';
  return cause instanceof Error ? cause.message : 'Could not read the bill. Try again.';
}

export default function ScanSaleBillScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const { can } = usePermissions();
  const window = useWindowDimensions();
  const [phase, setPhase] = useState<Phase>('capture');
  // The photo shrinks to a strip while the lines are scrolled, so they get the screen; back at the top it grows again.
  const [photoSmall, setPhotoSmall] = useState(false);
  const dragging = useRef(false);
  const resizedAt = useRef(0);
  const resizePhoto = (small: boolean) => {
    if (small === photoSmall) return;
    // A short list can fit once the photo shrinks and snap back to the top: wait a moment before growing it again.
    if (!small && Date.now() - resizedAt.current < 500) return;
    resizedAt.current = Date.now();
    LayoutAnimation.configureNext(LayoutAnimation.create(180, 'easeInEaseOut', 'opacity'));
    setPhotoSmall(small);
  };
  const [photo, setPhoto] = useState<string | null>(null);
  const [scan, setScan] = useState<SaleBillScan | null>(null);
  const [lines, setLines] = useState<ReviewLine[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ lineId: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // Kept apart from the scan error, which each new reading clears: without products no line can match.
  const [productsError, setProductsError] = useState('');
  const [reloadingProducts, setReloadingProducts] = useState(false);
  const [leaveAction, setLeaveAction] = useState<Parameters<typeof navigation.dispatch>[0] | null>(null);
  // Leaving is a state change first, so the unsaved-scan guard is off before navigating.
  const [exit, setExit] = useState<(() => void) | null>(null);
  const attempt = useRef(0);
  const productsLoad = useRef<Promise<ProductRecord[]> | null>(null);
  const list = useRef<ScrollViewInstance>(null);
  const rowY = useRef<Record<string, number>>({});
  const deviceOnly = isDeviceOnly(appSession.current);
  // Profile → Bill scan: read on this phone with Gemini, or on the server.
  const [scanSettings, setScanSettings] = useState<BillScanSettings | null>(null);
  const phoneScans = !!scanSettings && scansOnDevice(scanSettings);
  useEffect(() => { void loadBillScanSettings().then(setScanSettings).catch(() => setScanSettings(null)); }, []);

  usePreventRemove(phase === 'review' && !exit, ({ data }) => setLeaveAction(data.action));
  useEffect(() => { exit?.(); }, [exit]);

  useEffect(() => {
    const session = appSession.current;
    if (!session) return;
    const load = fetchProducts(session);
    productsLoad.current = load;
    load.then((list) => { setProducts(list); setProductsError(''); }).catch(() => setProductsError(PRODUCTS_FAILED));
  }, []);

  const reloadProducts = async () => {
    const session = appSession.current;
    if (!session || reloadingProducts) return;
    setReloadingProducts(true);
    try {
      const load = fetchProducts(session);
      productsLoad.current = load;
      const list = await load;
      setProducts(list);
      setProductsError('');
      if (scan) setLines((current) => rematchUnpicked(current, scan, list));
    } catch {
      setProductsError(PRODUCTS_FAILED);
    } finally {
      setReloadingProducts(false);
    }
  };

  const read = async (image: string) => {
    const session = appSession.current;
    if (!session) return;
    const id = ++attempt.current;
    setPhoto(image); setPhase('reading'); setError(''); setNotice('');
    try {
      const shopProductsLoad = productsLoad.current?.catch(() => products) ?? Promise.resolve(products);
      const settings = scanSettings ?? await loadBillScanSettings();
      const [result, shopProducts] = scansOnDevice(settings)
        ? await shopProductsLoad.then(async (list) => [await scanBillOnDevice(image, list, settings, await fetchProductAliases(session).catch(() => [])), list] as const)
        : await Promise.all([scanSaleBill(session, image), shopProductsLoad]);
      if (id !== attempt.current) return;
      setScan(result);
      setLines(initialReviewLines(result, shopProducts));
      setSelectedId(result.lines[0]?.id ?? null);
      setPhase('review');
    } catch (cause) {
      if (id !== attempt.current) return;
      setError(scanError(cause));
      setPhase('capture');
    }
  };

  const pickFromGallery = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1, allowsEditing: false });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      const file = await storePickedFile({ uri: asset.uri, name: asset.fileName ?? 'bill-photo.jpg', mimeType: asset.mimeType ?? 'image/jpeg', size: asset.fileSize, width: asset.width, height: asset.height, file: asset.file }, 'sale');
      void read(file.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open the photo.');
    } finally {
      setBusy(false);
    }
  };

  const productOf = (line: ReviewLine) => products.find((product) => product.id === line.productId);
  const update = (id: string, change: (line: ReviewLine) => ReviewLine) => setLines((current) => current.map((line) => (line.id === id ? change(line) : line)));
  const select = (id: string) => {
    setSelectedId(id);
    const y = rowY.current[id];
    if (y !== undefined) list.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
  };

  const blocking = blockingLines(lines, products);
  const kept = lines.filter((line) => line.included);
  const total = kept.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.price) || 0), 0);
  const mismatch = scan ? linesTotalMismatch(kept.map((line) => ({ quantity: line.quantity, rate: line.price, amount: null })), scan.written.total) : '';
  const previewLines: PreviewLine[] = lines.map((line, index) => ({ id: line.id, number: index + 1, label: productOf(line)?.name ?? line.scanned.name, box: line.scanned.box, status: reviewStatus(line, productOf(line)) }));

  const continueToBill = () => {
    const session = appSession.current;
    if (!session?.businessId || !scan || blocking.length || !kept.length) return;
    sendScannedBill({ lines: toQuickLines(lines), referenceImage: scan.image.url, customerName: scan.written.customerName, learnedAliases: learnedAliasesFrom(lines), businessId: session.businessId });
    setExit(() => () => router.replace('/sale/quick'));
  };

  if (deviceOnly && !scanSettings) return <AppScreen><View /></AppScreen>;
  if (deviceOnly && !phoneScans) {
    return (
      <AppScreen>
        <View style={styles.header}><BackButton onPress={() => router.back()} /><Text style={styles.title}>Scan bill</Text></View>
        <View style={styles.card}><Text style={styles.body}>In guest mode, bills can be read on this phone with your own Gemini key: turn it on in Profile → Bill scan. Or create an account from Profile to have Invento’s server read them.</Text></View>
      </AppScreen>
    );
  }

  return (
    <AppScreen>
      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
        <View style={styles.fill}>
          <Text style={styles.title}>Scan bill</Text>
          <Text style={styles.meta}>{phase === 'review' ? 'Check each line, then continue to the bill' : 'Photograph a handwritten sale bill'}</Text>
        </View>
      </View>

      {phase === 'capture' ? (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.card}>
            <Ionicons name="document-text-outline" size={36} color="#176B50" />
            <Text style={styles.bold}>For the best reading</Text>
            <Text style={styles.body}>• Lay the bill flat in good light{'\n'}• Fill the frame with the bill, straight on{'\n'}• One bill per photo</Text>
            <Text style={styles.meta}>{phoneScans ? 'The photo is read on this phone by Google Gemini, with your key.' : 'The photo is read by AI on the Invento server.'} Nothing is saved until you record the sale.</Text>
          </View>
          <View style={styles.actions}>
            <CameraPhoto kind="sale" disabled={busy} onBusy={setBusy} onChange={(file) => void read(file.url)} />
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void pickFromGallery()} style={styles.link}><Text style={styles.green}>Choose from gallery</Text></Pressable>
          </View>
          {productsError ? <Text style={styles.warning}>{productsError}</Text> : null}
          {photo && error ? <Pressable accessibilityRole="button" onPress={() => void read(photo)} style={styles.link}><Text style={styles.green}>Try this photo again</Text></Pressable> : null}
          <FormError message={error} />
        </ScrollView>
      ) : null}

      {phase === 'reading' && photo ? (
        <View style={styles.content}>
          <View style={[styles.reading, { height: Math.min(window.height * 0.5, 420) }]}>
            <StoredImage source={fileSource(photo)} style={StyleSheet.absoluteFill} resizeMode="contain" />
            <View style={styles.readingOverlay}>
              <ActivityIndicator color="#FFFFFF" size="large" />
              <Text style={styles.readingText}>Reading the bill…</Text>
            </View>
          </View>
          <ActionButton variant="secondary" title="Cancel" onPress={() => { attempt.current++; setPhase('capture'); }} />
        </View>
      ) : null}

      {phase === 'review' && scan ? (
        <>
          <View style={styles.previewWrap}>
            <BillScanPreview uri={photo ?? scan.image.url} image={scan.image} lines={previewLines} selectedId={selectedId} onSelect={select} height={photoSmall ? PHOTO_STRIP : Math.min(window.height * 0.34, 320)} />
          </View>
          <ScrollView
            ref={list}
            style={styles.fill}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            scrollEventThrottle={32}
            onScrollBeginDrag={() => { dragging.current = true; }}
            onScrollEndDrag={() => { dragging.current = false; }}
            onMomentumScrollBegin={() => { dragging.current = true; }}
            onMomentumScrollEnd={() => { dragging.current = false; }}
            onScroll={(event) => {
              const y = event.nativeEvent.contentOffset.y;
              if (y > 24) resizePhoto(true);
              // Only a person scrolling back up grows it: the list snapping back after the photo shrank must not.
              else if (y <= 2 && dragging.current) resizePhoto(false);
            }}
          >
            {notice ? <Text style={styles.notice}>{notice}</Text> : null}
            {productsError ? (
              <View style={[styles.warningBox, styles.row]}>
                <Text style={[styles.warningText, styles.fill]}>{productsError}</Text>
                <Pressable accessibilityRole="button" disabled={reloadingProducts} onPress={() => void reloadProducts()} style={styles.link}>
                  <Text style={styles.green}>{reloadingProducts ? 'Reloading…' : 'Reload products'}</Text>
                </Pressable>
              </View>
            ) : null}
            {scan.warnings.filter((warning) => !warning.startsWith('The lines add up')).map((warning) => <Text key={warning} style={styles.warning}>{warning}</Text>)}
            {mismatch ? <Text style={styles.warning}>{mismatch}</Text> : null}
            {scan.written.customerName || scan.written.date ? (
              <Text style={styles.meta}>On the bill: {[scan.written.customerName, scan.written.date].filter(Boolean).join(' · ')}</Text>
            ) : null}
            {lines.map((line, index) => {
              const product = productOf(line);
              const status = reviewStatus(line, product);
              const problem = reviewLineError(line, product);
              const unit = product ? product.sellingOptions?.find((option) => option.id === line.optionId)?.name ?? formatUnitLabel(product.unit) : line.scanned.unit ? formatUnitLabel(line.scanned.unit) : '';
              return (
                <Pressable
                  key={line.id}
                  onLayout={(event) => { rowY.current[line.id] = event.nativeEvent.layout.y; }}
                  onPress={() => setSelectedId(line.id)}
                  accessibilityState={{ selected: selectedId === line.id }}
                  style={[styles.line, { borderLeftColor: STATUS_COLOR[status] }, selectedId === line.id && styles.lineSelected, !line.included && styles.lineRemoved]}
                >
                  <View style={styles.row}>
                    <View style={[styles.number, { backgroundColor: STATUS_COLOR[status] }]}><Text style={styles.numberText}>{index + 1}</Text></View>
                    <Text numberOfLines={1} style={[styles.meta, styles.fill]}>“{line.scanned.text || line.scanned.name}”</Text>
                    <Text style={[styles.status, { color: STATUS_COLOR[status] }]}>{status === 'pick' && product ? 'Confirm product' : STATUS_TEXT[status]}</Text>
                  </View>
                  {line.included ? (
                    <>
                      <Pressable accessibilityRole="button" accessibilityLabel={product ? `Change product, now ${product.name}` : 'Choose product'} onPress={() => { setSelectedId(line.id); setPicking(line.id); }} style={styles.productButton}>
                        <Text style={[styles.bold, styles.fill, !product && styles.missing]}>{product ? product.name : `Choose product for “${line.scanned.name}”`}</Text>
                        <Text style={styles.green}>{product ? 'Change' : 'Choose'}</Text>
                      </Pressable>
                      <View style={styles.row}>
                        <View style={styles.field}>
                          <Text style={styles.small}>Qty{unit ? ` (${unit})` : ''}</Text>
                          <TextInput accessibilityLabel={`Quantity, line ${index + 1}`} value={line.quantity} onChangeText={(quantity) => update(line.id, (current) => ({ ...current, quantity, converted: undefined }))} keyboardType="decimal-pad" style={styles.input} />
                        </View>
                        <View style={styles.field}>
                          <Text style={styles.small}>Rate (₹)</Text>
                          <TextInput accessibilityLabel={`Rate, line ${index + 1}`} value={line.price} onChangeText={(price) => update(line.id, (current) => ({ ...current, price }))} keyboardType="decimal-pad" style={styles.input} />
                        </View>
                        <View style={styles.amount}>
                          <Text style={styles.small}>Amount</Text>
                          <Text style={styles.bold}>{formatMoney((Number(line.quantity) || 0) * (Number(line.price) || 0))}</Text>
                        </View>
                      </View>
                      {line.converted ? <Text style={styles.meta}>Converted {line.converted}</Text> : null}
                      {line.scanned.amount && Math.abs(Number(line.scanned.amount) - (Number(line.quantity) || 0) * (Number(line.price) || 0)) > 1 ? <Text style={styles.meta}>Bill says {formatMoney(Number(line.scanned.amount))} for this line.</Text> : null}
                      {problem && product ? <Text style={styles.error}>{problem}</Text> : null}
                      <View style={styles.row}>
                        {product && !problem && (status === 'check' || status === 'pick') ? <Pressable accessibilityRole="button" onPress={() => update(line.id, (current) => ({ ...current, confirmed: true }))} style={styles.link}><Text style={styles.green}>Looks right</Text></Pressable> : null}
                        <Pressable accessibilityRole="button" onPress={() => update(line.id, (current) => ({ ...current, included: false }))} style={styles.link}><Text style={styles.danger}>Remove line</Text></Pressable>
                      </View>
                    </>
                  ) : (
                    <Pressable accessibilityRole="button" onPress={() => update(line.id, (current) => ({ ...current, included: true }))} style={styles.link}><Text style={styles.green}>Add back</Text></Pressable>
                  )}
                </Pressable>
              );
            })}
            {!lines.length ? <Text style={styles.body}>No items were found. Retake the photo closer and in better light.</Text> : null}
            <Pressable accessibilityRole="button" onPress={() => { setPhase('capture'); setScan(null); setLines([]); setPhotoSmall(false); }} style={styles.link}><Text style={styles.green}>Retake photo</Text></Pressable>
          </ScrollView>
          <View style={styles.footer}>
            <View style={styles.row}>
              <Text style={[styles.meta, styles.fill]}>{kept.length} line{kept.length === 1 ? '' : 's'}{scan.written.total ? ` · bill total ${formatMoney(Number(scan.written.total))}` : ''}</Text>
              <Text style={styles.totalText}>{formatMoney(total)}</Text>
            </View>
            {blocking.length ? <Text style={styles.error}>{blocking.length} line{blocking.length === 1 ? ' needs' : 's need'} a product or a fix (red).</Text> : null}
            <ActionButton fullWidth title="Continue to bill" disabled={Boolean(blocking.length) || !kept.length} onPress={continueToBill} />
          </View>
        </>
      ) : null}

      {picking ? (() => {
        const line = lines.find((entry) => entry.id === picking);
        if (!line) return null;
        return (
          <ProductPickerSheet
            line={line}
            products={products}
            canCreate={can('products.create')}
            onClose={() => setPicking(null)}
            onPick={(product, optionId) => { update(line.id, (current) => ({ ...assignProduct(current, product, optionId), confirmed: true })); setPicking(null); }}
            onCreate={() => { setPicking(null); setCreating({ lineId: line.id, name: line.scanned.name }); }}
          />
        );
      })() : null}
      {creating ? (() => {
        const line = lines.find((entry) => entry.id === creating.lineId);
        if (!line) return null;
        return (
          <NewProductSheet
            line={line}
            name={creating.name}
            products={products}
            canAdjustStock={can('inventory.adjust')}
            onClose={() => setCreating(null)}
            onCreated={(product, message) => {
              setProducts((current) => [...current, product]);
              update(line.id, (current) => ({ ...assignProduct(current, product), confirmed: true }));
              setNotice(message);
              setCreating(null);
            }}
          />
        );
      })() : null}
      <ConfirmationDialog
        visible={!!leaveAction}
        title="Leave this scan?"
        message="The lines you checked will be lost. The photo stays on this device."
        confirmLabel="Leave"
        cancelLabel="Keep checking"
        onCancel={() => setLeaveAction(null)}
        onConfirm={() => {
          const action = leaveAction;
          setLeaveAction(null);
          if (action) setExit(() => () => navigation.dispatch(action));
        }}
      />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  title: { fontSize: 20, fontWeight: '800', color: '#24332A' },
  content: { padding: 16, gap: 12, paddingBottom: 24 },
  card: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#DEE6E1', borderRadius: 14, padding: 16, gap: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 20, paddingHorizontal: 4 },
  previewWrap: { paddingHorizontal: 16 },
  reading: { width: '100%', borderRadius: 12, overflow: 'hidden', backgroundColor: '#111111' },
  readingOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', gap: 12 },
  readingText: { color: '#FFFFFF', fontWeight: '700', fontSize: 16 },
  line: { backgroundColor: '#FFFFFF', borderRadius: 12, borderWidth: 1, borderColor: '#DEE6E1', borderLeftWidth: 5, padding: 12, gap: 8 },
  lineSelected: { borderColor: '#176B50', backgroundColor: '#F4FAF7' },
  lineRemoved: { opacity: 0.6 },
  number: { minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  numberText: { color: '#FFFFFF', fontWeight: '800', fontSize: 12 },
  status: { fontWeight: '700', fontSize: 12 },
  productButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  missing: { color: '#B42318' },
  field: { flex: 1, minWidth: 80, gap: 4 },
  amount: { minWidth: 90, alignItems: 'flex-end', gap: 4 },
  input: { minHeight: 44, borderWidth: 1, borderColor: '#DEE5E1', borderRadius: 8, paddingHorizontal: 10, color: '#111827', backgroundColor: '#FFFFFF' },
  footer: { padding: 16, gap: 8, borderTopWidth: 1, borderTopColor: '#E5EAE7', backgroundColor: '#FFFFFF' },
  totalText: { fontSize: 18, fontWeight: '800', color: '#24332A' },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
  fill: { flex: 1, minWidth: 0 },
  link: { minHeight: 44, justifyContent: 'center' },
  bold: { fontWeight: '700', color: '#24332A' },
  body: { color: '#24332A', lineHeight: 22 },
  meta: { color: '#737B77' },
  small: { color: '#737B77', fontSize: 12 },
  green: { color: '#176B50', fontWeight: '700' },
  danger: { color: '#B42318', fontWeight: '700' },
  error: { color: '#B42318' },
  warning: { color: '#8A5A00', backgroundColor: '#FFF7E6', borderRadius: 8, padding: 10 },
  warningBox: { backgroundColor: '#FFF7E6', borderRadius: 8, paddingHorizontal: 10 },
  warningText: { color: '#8A5A00' },
  notice: { color: '#176B50', backgroundColor: '#EDF4F0', borderRadius: 8, padding: 10 },
});
