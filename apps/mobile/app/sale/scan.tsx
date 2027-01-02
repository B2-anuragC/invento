import type { ScrollViewInstance } from 'react-native';
import { BackButton } from '@/components/back-button';
import { BillChooser } from '@/components/bill-chooser';
import { BillScanPreview, type PreviewLine } from '@/components/bill-scan-preview';
import { CameraPhoto } from '@/components/camera-photo';
import { FormError } from '@/components/form-error';
import { ActionButton, AppScreen, ConfirmationDialog, formatUnitLabel } from '@/components/invento-ui';
import { LineEditSheet, NewProductSheet, ProductPickerSheet } from '@/components/scan-line-editor';
import { ACTION_TONE, amountOf, FinishGroupCard, quantityText, ReviewRow } from '@/components/scan-review-list';
import { StoredImage } from '@/components/stored-image';
import { Ionicons } from '@/components/ui/icon';
import { ApiError, appSession, fetchFinishes, fetchProductAliases, fetchProducts, findSaleBills, scanSaleBill, type ProductRecord } from '@/services/api';
import { assignProduct, blankReviewLine, blockingLines, initialReviewLines, learnedAliasesFrom, linesNeeding, nextOf, rematchUnpicked, reviewLayout, rowAction, toQuickLines, withFinishWeights, type ReviewLine } from '@/services/bill-scan';
import { fileSource, storePickedFile } from '@/services/file-storage';
import { formatDate, formatMoney } from '@/services/format';
import { usePermissions } from '@/services/permissions';
import { isDeviceOnly } from '@/services/runtime-mode';
import { loadBillScanSettings, scansOnDevice, type BillScanSettings } from '@/services/bill-scan-settings';
import { findBillsWithKeys, scanBillWithKeys } from '@/services/scan-runner';
import { sendScannedBill } from '@/services/scan-handoff';
import { linesTotalMismatch, type AluminiumFinishRecord, type BillsOnPhoto, type SaleBillScan, type ScanBox } from '@invento/shared';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { useNavigation, usePreventRemove } from 'expo-router/react-navigation';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

// capture → finding (are there several bills on the photo?) → choose (only then) → reading → review
type Phase = 'capture' | 'finding' | 'choose' | 'reading' | 'review';

const UNCHECKED_PHOTO = 'Could not check this photo for more than one bill, so the whole photo was read.';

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
  const [photo, setPhoto] = useState<string | null>(null);
  const [scan, setScan] = useState<SaleBillScan | null>(null);
  // The bills found on the photo, kept so another one can be scanned from the same photo.
  const [found, setFound] = useState<BillsOnPhoto | null>(null);
  const [finishes, setFinishes] = useState<AluminiumFinishRecord[]>([]);
  // The line open in the slide-up panel, and finish groups the person opened or closed themselves.
  const [editing, setEditing] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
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
  // Where each row and finish group sits in the list, to scroll to a line.
  const rowY = useRef<Record<string, number>>({});
  const groupY = useRef<Record<string, number>>({});
  const deviceOnly = isDeviceOnly(appSession.current);
  // The API key that found the bills on this photo, so the reading uses the same one.
  const usedKey = useRef<string | null>(null);
  // Said on the review screen: a key ran out on this photo and the next one took over.
  const keyNote = useRef('');
  // Profile → Bill scan: read on this phone with the person's own API keys, or on the server.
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
    // Without the finishes, aluminium sections are simply listed like any other line.
    void fetchFinishes(session).then(setFinishes).catch(() => undefined);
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

  /** Reads the bill on the photo; with `region`, only that part of it (the bill the person chose). */
  const readBill = async (image: string, region: ScanBox | undefined, id: number, note = '') => {
    const session = appSession.current;
    if (!session) return;
    note = [note, keyNote.current].filter(Boolean).join(' ');
    setPhase('reading'); setError(''); setNotice(note);
    try {
      const shopProductsLoad = productsLoad.current?.catch(() => products) ?? Promise.resolve(products);
      const settings = scanSettings ?? await loadBillScanSettings();
      let switched = '';
      const [result, shopProducts] = scansOnDevice(settings)
        ? await shopProductsLoad.then(async (list) => {
          const outcome = await scanBillWithKeys(image, list, await fetchProductAliases(session).catch(() => []), region, usedKey.current);
          switched = outcome.notice;
          return [outcome.result, list] as const;
        })
        : await Promise.all([scanSaleBill(session, image, region), shopProductsLoad]);
      if (id !== attempt.current) return;
      // Says so when a key ran out and the next one read the bill.
      if (switched) setNotice([note, switched].filter(Boolean).join(' '));
      setScan(result);
      setLines(initialReviewLines(result, shopProducts));
      setSelectedId(result.lines[0]?.id ?? null);
      setEditing(null); setOpenGroups({});
      rowY.current = {}; groupY.current = {};
      setPhase('review');
    } catch (cause) {
      if (id !== attempt.current) return;
      setError(scanError(cause));
      setPhase(region && found && found.bills.length > 1 ? 'choose' : 'capture');
    }
  };

  /**
   * A new photo: first find the bills on it. With more than one, the person
   * chooses which to scan before anything is read; otherwise it is read whole.
   */
  const read = async (image: string) => {
    const session = appSession.current;
    if (!session) return;
    const id = ++attempt.current;
    setPhoto(image); setFound(null); setPhase('finding'); setError(''); setNotice('');
    let bills: BillsOnPhoto | null = null;
    keyNote.current = '';
    try {
      const settings = scanSettings ?? await loadBillScanSettings();
      usedKey.current = null;
      if (scansOnDevice(settings)) {
        const outcome = await findBillsWithKeys(image);
        usedKey.current = outcome.key.id;
        keyNote.current = outcome.notice;
        bills = outcome.result;
      } else bills = await findSaleBills(session, image);
    } catch {
      // The reading below reports what is wrong (no connection, a bad key); a finder hiccup alone should not stop a scan.
    }
    if (id !== attempt.current) return;
    if (bills && bills.bills.length > 1) { setFound(bills); setPhase('choose'); return; }
    await readBill(bills?.image.url ?? image, undefined, id, bills ? '' : UNCHECKED_PHOTO);
  };

  const scanChosen = (region: ScanBox | undefined) => {
    if (!found) return;
    void readBill(found.image.url, region, ++attempt.current);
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
  const numberOf = (line: ReviewLine) => lines.indexOf(line) + 1;
  const unitOf = (line: ReviewLine) => {
    const product = productOf(line);
    return product ? product.sellingOptions?.find((option) => option.id === line.optionId)?.name ?? formatUnitLabel(product.unit) : line.scanned.unit ? formatUnitLabel(line.scanned.unit) : '';
  };

  const blocking = blockingLines(lines, products);
  const kept = lines.filter((line) => line.included);
  // Sections have no amount: they are counted under the weight of their finish.
  const billed = kept.filter((line) => !line.section);
  const total = kept.reduce((sum, line) => sum + amountOf(line), 0);
  const mismatch = scan ? linesTotalMismatch(billed.map((line) => ({ quantity: line.quantity, rate: line.price, amount: null })), scan.written.total) : '';
  const previewLines: PreviewLine[] = lines.map((line, index) => ({ id: line.id, number: index + 1, label: productOf(line)?.name ?? line.scanned.name, box: line.scanned.box, tone: ACTION_TONE[rowAction(line, productOf(line))] }));
  const layout = reviewLayout(lines, products, finishes);
  const groupOf = (id: string) => layout.groups.find((group) => group.lines.some((line) => line.id === id));
  // A finish group starts open only when something inside needs the person.
  const isOpen = (finishId: string, action: string) => openGroups[finishId] ?? action !== 'done';
  const needing = linesNeeding([...layout.groups.flatMap((group) => group.lines), ...layout.rest], products);

  /** Shows a line in the list: opens its finish group, scrolls to it and marks it on the photo. */
  const select = (id: string) => {
    setSelectedId(id);
    const group = groupOf(id);
    const wasOpen = !group || isOpen(group.finishId, group.action);
    if (group && !wasOpen) setOpenGroups((current) => ({ ...current, [group.finishId]: true }));
    const scroll = () => {
      const y = (group ? groupY.current[group.finishId] ?? 0 : 0) + (rowY.current[id] ?? 0);
      list.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
    };
    // A group that was closed lays its rows out first.
    if (wasOpen) scroll(); else setTimeout(scroll, 120);
  };

  const rowHandlers = (line: ReviewLine) => {
    const action = rowAction(line, productOf(line));
    return {
      action,
      onOpen: () => { setSelectedId(line.id); if (action === 'undo') return; if (action === 'choose') setPicking(line.id); else setEditing(line.id); },
      onAction: () => {
        setSelectedId(line.id);
        if (action === 'ok') update(line.id, (current) => ({ ...current, confirmed: true }));
        else if (action === 'choose') setPicking(line.id);
        else if (action === 'fix') setEditing(line.id);
        else if (action === 'undo') update(line.id, (current) => ({ ...current, included: true }));
      },
      onRemove: () => update(line.id, (current) => ({ ...current, included: false })),
    };
  };

  const addMissing = () => {
    const line = blankReviewLine(`added-${Date.now()}`);
    setLines((current) => [...current, line]);
    setSelectedId(line.id);
    setPicking(line.id);
  };
  /** Closing the product list on a line that was just added, with nothing chosen, takes the empty line away again. */
  const closePicker = () => {
    const id = picking;
    setPicking(null);
    if (id) setLines((current) => current.filter((line) => line.id !== id || line.productId || line.scanned.name || line.scanned.text));
  };
  /** After a product is chosen: a line that still needs a quantity or price opens for it. */
  const productChosen = (id: string, next: ReviewLine, product: ProductRecord) => {
    const list = products.some((entry) => entry.id === product.id) ? products : [...products, product];
    setLines((current) => withFinishWeights(current.map((line) => (line.id === id ? next : line)), list));
    if (rowAction(next, product) === 'fix') setEditing(id);
  };

  const continueToBill = () => {
    const session = appSession.current;
    if (!session?.businessId || !scan || blocking.length || !kept.length) return;
    sendScannedBill({ lines: toQuickLines(lines, products), referenceImage: scan.image.url, customerName: scan.written.customerName, learnedAliases: learnedAliasesFrom(lines), businessId: session.businessId });
    setExit(() => () => router.replace('/sale/quick'));
  };

  if (deviceOnly && !scanSettings) return <AppScreen><View /></AppScreen>;
  if (deviceOnly && !phoneScans) {
    return (
      <AppScreen>
        <View style={styles.header}><BackButton onPress={() => router.back()} /><Text style={styles.title}>Scan bill</Text></View>
        <View style={styles.card}><Text style={styles.body}>In guest mode, bills can be read on this phone with your own API key (Gemini or Claude): add one in Profile → Bill scan. Or create an account from Profile to have Invento’s server read them.</Text></View>
      </AppScreen>
    );
  }

  return (
    <AppScreen>
      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
        <View style={styles.fill}>
          <Text style={styles.title}>Scan bill</Text>
          <Text style={styles.meta}>{phase === 'review' ? 'Check the coloured lines, then continue to the bill' : phase === 'choose' ? 'This photo has more than one bill' : 'Photograph a handwritten sale bill'}</Text>
        </View>
      </View>

      {phase === 'capture' ? (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.card}>
            <Ionicons name="document-text-outline" size={36} color="#176B50" />
            <Text style={styles.bold}>For the best reading</Text>
            <Text style={styles.body}>• Lay the bill flat in good light{'\n'}• Fill the frame with the bill, straight on{'\n'}• Several bills on one page are fine: you choose which one to scan</Text>
            <Text style={styles.meta}>{phoneScans ? 'The photo is read on this phone with your own API key.' : 'The photo is read by AI on the Invento server.'} Nothing is saved until you record the sale.</Text>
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

      {(phase === 'reading' || phase === 'finding') && photo ? (
        <View style={styles.content}>
          <View style={[styles.reading, { height: Math.min(window.height * 0.5, 420) }]}>
            <StoredImage source={fileSource(photo)} style={StyleSheet.absoluteFill} resizeMode="contain" />
            <View style={styles.readingOverlay}>
              <ActivityIndicator color="#FFFFFF" size="large" />
              <Text style={styles.readingText}>{phase === 'finding' ? 'Looking for bills on this page…' : 'Reading the bill…'}</Text>
            </View>
          </View>
          <ActionButton variant="secondary" title="Cancel" onPress={() => { attempt.current++; setPhase(phase === 'reading' && found && found.bills.length > 1 ? 'choose' : 'capture'); }} />
        </View>
      ) : null}

      {phase === 'choose' && found && photo ? (
        <>
          <BillChooser found={found} uri={photo} onScan={scanChosen} onRetake={() => { setPhase('capture'); setFound(null); }} />
          {error ? <View style={styles.chooseError}><FormError message={error} /></View> : null}
        </>
      ) : null}

      {phase === 'review' && scan ? (
        <>
          <View style={styles.previewWrap}>
            <BillScanPreview
              uri={photo ?? scan.image.url}
              image={scan.image}
              lines={previewLines}
              selectedId={selectedId}
              onSelect={setSelectedId}
              card={(id, close) => {
                const line = lines.find((entry) => entry.id === id);
                if (!line) return null;
                const product = productOf(line);
                const row = rowHandlers(line);
                return (
                  <View style={[styles.photoCard, { borderLeftColor: row.action === 'done' ? '#22C55E' : row.action === 'ok' ? '#F59E0B' : row.action === 'undo' ? '#9CA3AF' : '#EF4444' }]}>
                    <View style={styles.row}>
                      <Text numberOfLines={2} style={[styles.bold, styles.fill]}>{numberOf(line)} · {product?.name ?? `“${line.scanned.name || line.scanned.text}”`}</Text>
                      {line.section ? null : <Text style={styles.bold}>{formatMoney(amountOf(line))}</Text>}
                    </View>
                    <Text style={styles.meta}>{quantityText(line, unitOf(line))}{row.action === 'done' ? ' · read fine' : row.action === 'ok' ? ' · needs a check' : row.action === 'choose' ? ' · no product chosen' : row.action === 'fix' ? ' · a value is missing' : ' · removed'}</Text>
                    <View style={styles.cardButtons}>
                      {row.action === 'ok' ? <View style={styles.fill}><ActionButton fullWidth title="OK" onPress={row.onAction} /></View> : null}
                      {row.action === 'undo' ? <View style={styles.fill}><ActionButton fullWidth title="Undo" onPress={row.onAction} /></View> : null}
                      {row.action === 'choose' ? <View style={styles.fill}><ActionButton fullWidth title="Choose" onPress={() => { close(); setPicking(line.id); }} /></View> : null}
                      {row.action !== 'undo' && row.action !== 'choose' ? <View style={styles.fill}><ActionButton fullWidth variant={row.action === 'fix' ? 'primary' : 'secondary'} title={row.action === 'fix' ? 'Fix' : 'Change'} onPress={() => { close(); setEditing(line.id); }} /></View> : null}
                      <View style={styles.fill}><ActionButton fullWidth variant="secondary" title="Show in list" onPress={() => { close(); select(line.id); }} /></View>
                    </View>
                  </View>
                );
              }}
            />
          </View>
          <View style={styles.summary}>
            <Text style={[styles.meta, styles.fill]}>{billed.length} item{billed.length === 1 ? '' : 's'}</Text>
            {needing.check.length ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`${needing.check.length} to check. Go to the next one.`} onPress={() => { const next = nextOf(needing.check, selectedId); if (next) select(next); }} hitSlop={8} style={[styles.chip, styles.chipAmber]}>
                <Text style={styles.chipAmberText}>{needing.check.length} to check ›</Text>
              </Pressable>
            ) : null}
            {needing.fix.length ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`${needing.fix.length} to ${needing.choosing ? 'choose' : 'fix'}. Go to the next one.`} onPress={() => { const next = nextOf(needing.fix, selectedId); if (next) select(next); }} hitSlop={8} style={[styles.chip, styles.chipRed]}>
                <Text style={styles.chipRedText}>{needing.fix.length} to {needing.choosing ? 'choose' : 'fix'} ›</Text>
              </Pressable>
            ) : null}
            {!needing.check.length && !needing.fix.length && kept.length ? <Text style={styles.green}>All checked</Text> : null}
          </View>
          <ScrollView ref={list} style={styles.fill} contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="handled">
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
              <Text style={styles.meta}>On the bill: {[scan.written.customerName, scan.written.date ? formatDate(scan.written.date) : null].filter(Boolean).join(' · ')}</Text>
            ) : null}
            {layout.groups.map((group, index) => (
              <FinishGroupCard
                key={group.finishId}
                group={group}
                index={finishes.findIndex((finish) => finish.id === group.finishId)}
                open={isOpen(group.finishId, group.action)}
                onToggle={() => setOpenGroups((current) => ({ ...current, [group.finishId]: !isOpen(group.finishId, group.action) }))}
                onY={(y) => { groupY.current[group.finishId] = y; }}
              >
                {group.lines.map((line) => (
                  <ReviewRow key={line.id} nested number={numberOf(line)} line={line} name={line.section ? productOf(line)?.section || line.scanned.name : 'Total weight'} unit="kg" selected={selectedId === line.id} onY={(y) => { rowY.current[line.id] = y; }} {...rowHandlers(line)} />
                ))}
              </FinishGroupCard>
            ))}
            {layout.rest.map((line) => {
              const product = productOf(line);
              return <ReviewRow key={line.id} number={numberOf(line)} line={line} name={product?.name ?? (line.scanned.name || line.scanned.text ? `Choose for “${line.scanned.name || line.scanned.text}”` : 'Choose product')} unit={unitOf(line)} selected={selectedId === line.id} onY={(y) => { rowY.current[line.id] = y; }} {...rowHandlers(line)} />;
            })}
            {!lines.length ? <Text style={styles.body}>No items were found. Retake the photo closer and in better light.</Text> : null}
            <Pressable accessibilityRole="button" onPress={addMissing} style={styles.add}><Text style={styles.green}>+ Add missing item</Text></Pressable>
            <View style={styles.row}>
              {found && found.bills.length > 1 ? <Pressable accessibilityRole="button" onPress={() => { setPhase('choose'); setScan(null); setLines([]); }} style={[styles.link, styles.fill]}><Text style={styles.green}>Scan another bill on this photo</Text></Pressable> : <View style={styles.fill} />}
              <Pressable accessibilityRole="button" onPress={() => { setPhase('capture'); setScan(null); setFound(null); setLines([]); }} style={styles.link}><Text style={styles.green}>Retake photo</Text></Pressable>
            </View>
          </ScrollView>
          <View style={styles.footer}>
            <View style={styles.row}>
              <Text style={[styles.meta, styles.fill]}>{billed.length} item{billed.length === 1 ? '' : 's'}{scan.written.total ? ` · bill says ${formatMoney(Number(scan.written.total))}` : ''}</Text>
              <Text style={styles.totalText}>{formatMoney(total)}</Text>
            </View>
            {blocking.length ? <Text style={styles.error}>{blocking.length} item{blocking.length === 1 ? ' needs' : 's need'} a product or a fix (red).</Text> : null}
            <ActionButton fullWidth title="Continue to bill" disabled={Boolean(blocking.length) || !kept.length} onPress={continueToBill} />
          </View>
        </>
      ) : null}

      {editing && !picking && !creating ? (() => {
        const line = lines.find((entry) => entry.id === editing);
        if (!line) return null;
        return (
          <LineEditSheet
            key={`${line.id}/${line.productId ?? ''}`}
            line={line}
            product={productOf(line)}
            number={numberOf(line)}
            onClose={() => setEditing(null)}
            onSave={(change) => { update(line.id, (current) => ({ ...current, ...change, converted: change.quantity === current.quantity ? current.converted : undefined, confirmed: true })); setEditing(null); }}
            onChangeProduct={() => setPicking(line.id)}
            onRemove={() => { update(line.id, (current) => ({ ...current, included: false })); setEditing(null); }}
          />
        );
      })() : null}
      {picking ? (() => {
        const line = lines.find((entry) => entry.id === picking);
        if (!line) return null;
        return (
          <ProductPickerSheet
            line={line}
            products={products}
            canCreate={can('products.create')}
            onClose={closePicker}
            onPick={(product, optionId) => { productChosen(line.id, { ...assignProduct(line, product, optionId), confirmed: true }, product); setPicking(null); }}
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
            onClose={() => { setCreating(null); setLines((current) => current.filter((entry) => entry.id !== line.id || entry.productId || entry.scanned.name || entry.scanned.text)); }}
            onCreated={(product, message) => {
              setProducts((current) => [...current, product]);
              productChosen(line.id, { ...assignProduct(line, product), confirmed: true }, product);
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
  summary: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4, minHeight: 44 },
  chip: { height: 28, borderRadius: 14, paddingHorizontal: 11, justifyContent: 'center' },
  chipAmber: { backgroundColor: '#FFF3D1' },
  chipAmberText: { color: '#8A5A00', fontWeight: '800', fontSize: 13 },
  chipRed: { backgroundColor: '#FBE5E2' },
  chipRedText: { color: '#B42318', fontWeight: '800', fontSize: 13 },
  listContent: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 20, gap: 6 },
  add: { minHeight: 46, borderRadius: 10, borderWidth: 1.5, borderStyle: 'dashed', borderColor: '#9DB5A9', alignItems: 'center', justifyContent: 'center' },
  photoCard: { backgroundColor: '#FFFFFF', borderRadius: 14, borderLeftWidth: 6, padding: 12, gap: 4 },
  cardButtons: { flexDirection: 'row', gap: 8, marginTop: 8 },
  chooseError: { paddingHorizontal: 16, paddingBottom: 8, backgroundColor: '#FFFFFF' },
  reading: { width: '100%', borderRadius: 12, overflow: 'hidden', backgroundColor: '#111111' },
  readingOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', gap: 12 },
  readingText: { color: '#FFFFFF', fontWeight: '700', fontSize: 16 },
  footer: { padding: 16, gap: 8, borderTopWidth: 1, borderTopColor: '#E5EAE7', backgroundColor: '#FFFFFF' },
  totalText: { fontSize: 18, fontWeight: '800', color: '#24332A' },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
  fill: { flex: 1, minWidth: 0 },
  link: { minHeight: 44, justifyContent: 'center' },
  bold: { fontWeight: '700', color: '#24332A' },
  body: { color: '#24332A', lineHeight: 22 },
  meta: { color: '#737B77' },
  green: { color: '#176B50', fontWeight: '700' },
  error: { color: '#B42318' },
  warning: { color: '#8A5A00', backgroundColor: '#FFF7E6', borderRadius: 8, padding: 10 },
  warningBox: { backgroundColor: '#FFF7E6', borderRadius: 8, paddingHorizontal: 10 },
  warningText: { color: '#8A5A00' },
  notice: { color: '#176B50', backgroundColor: '#EDF4F0', borderRadius: 8, padding: 10 },
});
