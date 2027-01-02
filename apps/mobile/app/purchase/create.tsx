import { DatePicker } from '@/components/date-picker';
import { BackButton } from '@/components/back-button';
import { dateKey, dayToTimestamp } from '@/services/date-limits';
import { supplierOffersProduct } from '@/services/supplier-catalog';
import { NOT_FROM_SUPPLIER, linesFromSupplier, removedBySupplierNotice, saveBlocker } from '@/services/form-blockers';
import { usePermissions } from '@/services/permissions';
import { PurchaseAttachment } from '@/components/purchase-attachment';
import { SupplierCatalogFields } from '@/components/supplier-catalog-fields';
import { TransactionFinanceFields } from '@/components/transaction-finance-fields';
import { purchaseLineTax, purchaseRateNote } from '@/services/gst';
import { ChargeGstSwitch } from '@/components/charge-gst-switch';
import { transactionTotals, validDueDate, requestKey } from '@/services/transaction-accounting';
import { saveDraft, readDraft, clearDraft, type TransactionDraft } from '@/services/transaction-drafts';
import { discardBillDialog } from '@/services/unsaved-changes';
import { usePreventRemove } from 'expo-router/react-navigation';
import { ApiError } from '@/services/api';
import { TransactionReceipt, type ReceiptData } from '@/components/transaction-receipt';
import { savedLineKey } from '@/services/bill-lines';
import { TransactionSaveNotice } from '@/components/transaction-save-notice';
import { isFinishStock } from '@invento/shared';
import { BundleFields } from '@/components/bundle-fields';
import { SectionLines } from '@/components/section-lines';
import { billableProducts, typedWeighed, weighedError, weighedInput, type BundleDraft, type SectionDraft } from '@/services/aluminium';
import { FormError } from '@/components/form-error';
import { transactionSaveLabel } from '@/services/save-label';
import { receiveMeasurement } from '@/services/measurement-handoff';
import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { capResults, matchesContactSearch, moreResultsHint } from '@/services/search-helpers';
import { editedPricesFromDraft } from '@/services/draft-prices';
import { ActivityIndicator, BackHandler, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { AppScreen, ConfirmationDialog, appColors, formatUnitLabel } from '@/components/invento-ui';
import { formatDateTime, formatMoney, formatQuantity } from '@/services/format';
import {
  appSession, type FileAttachment,
  createPurchase,
  createSupplier,
  fetchInventory,
  fetchProducts,
  fetchSuppliers,
  type ProductRecord,
  type SupplierRecord,
} from '@/services/api';
import { HIDDEN_COST } from '@/services/cost-visibility-core';

type RouteParams = { supplierId?: string | string[] };
const paramValue = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;


export default function CreatePurchaseScreen() {
  const router = useRouter();
  const { can } = usePermissions();
  const params = useLocalSearchParams<RouteParams>();
  const initialSupplierId = paramValue(params.supplierId);
  const [everyProduct, setProducts] = useState<ProductRecord[]>([]);
  // Sections are named under their finish, so the lists offer only what is billed.
  const products = useMemo(() => billableProducts(everyProduct), [everyProduct]);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [stock, setStock] = useState<Record<string, number>>({});
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  /** Sections typed under aluminium finishes. */
  const [sections, setSections] = useState<Record<string, SectionDraft[]>>({});
  /** Instead of sections, for finishes that came in more than one bundle; the quantity is then their total kg. */
  const [bundles, setBundles] = useState<Record<string, BundleDraft[]>>({});
  const weighed = (id: string) => ({ sections: sections[id], bundles: bundles[id] });
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [supplierId, setSupplierId] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [attachment, setAttachment] = useState<FileAttachment | undefined>();
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [supplierCategories, setSupplierCategories] = useState<string[]>([]);
  const [supplierProductIds, setSupplierProductIds] = useState<string[]>([]);
  const [supplierSearch, setSupplierSearch] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [showSupplierPicker, setShowSupplierPicker] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [paymentMode, setPaymentMode] = useState<'full' | 'partial' | 'credit'>('credit');
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [paidInput, setPaidInput] = useState('');
  const [chargeGst, setChargeGst] = useState(false);
  const [dueDate, setDueDate] = useState('');
  // The supplier's bill date; it also sets the purchase number's financial year.
  const [purchaseDay, setPurchaseDay] = useState(() => dateKey(new Date()));
  const [saveRequestId, setSaveRequestId] = useState(requestKey);
  const [draftCandidate, setDraftCandidate] = useState<TransactionDraft | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const [draftStorageError, setDraftStorageError] = useState('');
  usePreventRemove(saving, () => {});
  const [addingSupplier, setAddingSupplier] = useState(false);
  const [error, setError] = useState('');
  // Items taken off because the chosen supplier doesn't supply them.
  const [supplierNotice, setSupplierNotice] = useState('');
  const [receiptVisible, setReceiptVisible] = useState(false);
  const [leaveConfirm, setLeaveConfirm] = useState(false);
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null);
  const [saveOutcome, setSaveOutcome] = useState<'rejected' | 'unknown' | null>(null);
  const submitting = useRef(false);
  const discardDraftWrites = useRef(false);
  /** The latest unsaved draft, written by the debounce or when the screen closes. */
  const pendingDraft = useRef<TransactionDraft | null>(null);
  const savedBalancesForNext = useRef<Record<string, number> | null>(null);

  useEffect(() => {
    let active = true;
    const loadFormData = async () => {
      const session = appSession.current;
      if (!session) {
        setError('Sign in before recording a purchase.');
        setLoading(false);
        return;
      }
      try {
        const [productData, inventoryData, supplierData] = await Promise.all([
          fetchProducts(session),
          fetchInventory(session),
          fetchSuppliers(session),
        ]);
        if (!active) return;
        setProducts(productData);
        setSuppliers(supplierData);
        if (initialSupplierId && supplierData.some((supplier) => supplier.id === initialSupplierId)) {
          setSupplierId(initialSupplierId);
          setShowSupplierPicker(false);
        }
        setStock(inventoryData.reduce<Record<string, number>>((balances, item) => {
          balances[item.productId] = Number(item.quantity);
          return balances;
        }, {}));
        // Only prices the person types are kept; every other line uses the product's purchase price.
        setPrices({});
      } catch (loadError: unknown) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Could not load purchase details.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadFormData();
    return () => { active = false; };
  }, [initialSupplierId]);

  const filteredSuppliers = useMemo(() => {
    const query = supplierSearch.trim().toLowerCase();
    return suppliers.filter((supplier) => matchesContactSearch(query, `${supplier.name} ${supplier.contactName ?? ''}`, supplier.phone));
  }, [supplierSearch, suppliers]);

  const categories = useMemo(
    () => ['All', ...new Set(products.map((product) => product.category?.trim()).filter((value): value is string => Boolean(value)))],
    [products],
  );
  const filteredProducts = useMemo(() => {
    const query = productSearch.trim().toLowerCase();
    const supplier = suppliers.find((entry) => entry.id === supplierId);
    return products.filter((product) =>
      supplierOffersProduct(supplier, product, everyProduct) &&
      (category === 'All' || product.category === category) &&
      (!query || product.name.toLowerCase().includes(query) || product.sku.toLowerCase().includes(query) ||
        (product.barcode ?? '').toLowerCase().includes(query) || product.category?.toLowerCase().includes(query)),
    );
  }, [category, productSearch, products, everyProduct, suppliers, supplierId]);

  const purchaseItems = useMemo(
    () => products.flatMap((product) => {
      if (!Object.prototype.hasOwnProperty.call(quantities, product.id)) return [];
      const parsedQuantity = Number(quantities[product.id]);
      const quantity = Number.isFinite(parsedQuantity) ? parsedQuantity : 0;
      const price = Number(prices[product.id] ?? product.purchasePrice ?? 0);
      return [{ product, quantity, price }];
    }),
    [products, quantities, prices],
  );
  const { subtotal, tax: taxTotal, total } = transactionTotals(purchaseItems, {}, chargeGst);
  const paymentAmount = paymentMode === 'full' ? total.toFixed(2) : paymentMode === 'credit' ? '0.00' : paidInput;
  const paymentValid = (paymentMode !== 'partial' || (paidInput !== '' && Number(paidInput) > 0 && Number(paidInput) < total)) && validDueDate(paymentMode === 'full' ? '' : dueDate);
  const selectedSupplier = suppliers.find((supplier) => supplier.id === supplierId);
  const hasChanges = Boolean(supplierId || attachment) || purchaseItems.length > 0;

  // Leaving a purchase with unsaved items asks first, as the sale screen does.
  useEffect(() => {
    if (!hasChanges || receiptVisible || Platform.OS === 'web') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!submitting.current) setLeaveConfirm(true);
      return true;
    });
    return () => subscription.remove();
  }, [hasChanges, receiptVisible]);
  const linesValid = purchaseItems.every((item) => supplierOffersProduct(selectedSupplier, item.product, everyProduct) && item.quantity > 0 && item.price > 0 &&
    !(item.product.unit === 'PIECE' && !Number.isInteger(item.quantity)) && !weighedError(item.product, weighed(item.product.id)));

  useEffect(() => {
    if (loading || draftReady || !appSession.current) return;
    let active = true;
    readDraft(appSession.current, 'purchase').then((draft) => { if (active) setDraftCandidate(draft); }).catch(() => { if (active) setDraftStorageError('Could not read your saved draft.'); }).finally(() => { if (active) setDraftReady(true); });
    return () => { active = false; };
  }, [loading, draftReady]);

  const restoreDraft = () => {
    const draft = draftCandidate;
    if (!draft) return;
    const available = new Set(products.map((product) => product.id));
    // The same rule as choosing a supplier: items it doesn't supply are taken off, and the person is told.
    const supplier = suppliers.find((entry) => entry.id === draft.contactId);
    const { kept, removed } = linesFromSupplier(Object.fromEntries(Object.entries(draft.quantities).filter(([id]) => available.has(id))), everyProduct, supplier);
    setQuantities(kept);
    const keep = <T,>(typed: Record<string, T> | undefined) => Object.fromEntries(Object.entries(typed ?? {}).filter(([id]) => kept[id] !== undefined));
    setSections(keep(draft.sections)); setBundles(keep(draft.bundles));
    setSupplierNotice(removedBySupplierNotice(removed, supplier?.name));
    setAttachment(draft.attachment); setPrices(editedPricesFromDraft(draft, products, (product) => Number(product.purchasePrice ?? 0))); setSupplierId(draft.contactId); setShowSupplierPicker(!draft.contactId); setStep(draft.step);
    setPaymentMode(draft.paymentMode); setChargeGst(draft.chargeGst === true); setPaidInput(draft.paidInput); setDueDate(draft.dueDate); setPaymentMethod(draft.paymentMethod as string); setSaveRequestId(draft.requestId); setSaveOutcome(draft.outcome);
    setInvoiceNumber(draft.invoiceNumber ?? '');
    setPurchaseDay(draft.billDay && draft.billDay <= dateKey(new Date()) ? draft.billDay : dateKey(new Date()));
    setDraftCandidate(null);
    if (Object.keys(draft.quantities).some((id) => !available.has(id))) setError('Some products are no longer active and were removed from this draft.');
  };
  function flushDraft() {
    const draft = pendingDraft.current;
    const session = appSession.current;
    pendingDraft.current = null;
    if (!draft || !session || discardDraftWrites.current) return;
    void saveDraft(session, draft).catch(() => setDraftStorageError('Could not save this draft on your device. Keep this screen open.'));
  }
  const stopDraftWrites = () => { discardDraftWrites.current = true; pendingDraft.current = null; };
  const discardStoredDraft = async () => {
    const session = appSession.current;
    if (!session) return;
    try { await clearDraft(session, 'purchase'); setDraftCandidate(null); setSaveRequestId(requestKey()); } catch { setDraftStorageError('Could not discard the saved draft. Please try again.'); }
  };
  useEffect(() => {
    const session = appSession.current;
    if (!session || !draftReady || draftCandidate || loading || saving || receiptVisible || !(Object.keys(quantities).length || supplierId || attachment)) return;
    const draft: TransactionDraft = { version: 1, kind: 'purchase', requestId: saveRequestId, updatedAt: new Date().toISOString(), contactId: supplierId, contactName: selectedSupplier?.name ?? '', quantities, ...(Object.keys(sections).length ? { sections } : {}), ...(Object.keys(bundles).length ? { bundles } : {}), prices, editedPricesOnly: true, attachment, invoiceNumber, chargeGst, ...(purchaseDay && purchaseDay !== dateKey(new Date()) ? { billDay: purchaseDay } : {}), paymentMode, paidInput, dueDate, paymentMethod, step, outcome: saveOutcome };
    pendingDraft.current = draft;
    // Debounced: typing writes once it pauses; leaving the screen flushes the last draft below.
    const timer = setTimeout(flushDraft, 350);
    return () => clearTimeout(timer);
  }, [attachment, draftReady, draftCandidate, loading, saving, receiptVisible, quantities, sections, bundles, prices, invoiceNumber, supplierId, selectedSupplier?.name, chargeGst, purchaseDay, paymentMode, paidInput, dueDate, paymentMethod, step, saveRequestId, saveOutcome]);
  // Flush once, when the screen closes.
  useEffect(() => () => flushDraft(), []);

  // Back from creating a product: pick up the new product.
  const focusedOnce = useRef(false);
  useFocusEffect(useCallback(() => {
    if (!focusedOnce.current) { focusedOnce.current = true; return; }
    const session = appSession.current;
    if (!session) return;
    let active = true;
    fetchProducts(session).then((productData) => { if (active) setProducts(productData); }).catch(() => {});
    return () => { active = false; };
  }, []));

  // Applies a glass-calculator result when returning from the calculator.
  useFocusEffect(useCallback(() => {
    const measurement = receiveMeasurement('purchase');
    if (measurement) setQuantities((current) => ({ ...current, [measurement.productId]: measurement.quantity }));
  }, []));

  const changeQuantity = (productId: string, value: string) => {
    if (!/^\d{0,9}(?:\.\d{0,3})?$/.test(value)) return;
    setQuantities((current) => ({ ...current, [productId]: value }));
    if (error) setError('');
  };

  const changePrice = (productId: string, value: string) => {
    if (!/^\d{0,10}(?:\.\d{0,2})?$/.test(value)) return;
    setPrices((current) => ({ ...current, [productId]: value }));
    if (error) setError('');
  };

  /** What is typed under an aluminium line: sections, bundles, or nothing when the line goes. */
  const setWeighed = (productId: string, next: { sections?: SectionDraft[]; bundles?: BundleDraft[] }) => {
    const put = <T,>(value: T | undefined) => (current: Record<string, T>) => { const { [productId]: _old, ...rest } = current; return value === undefined ? rest : { ...rest, [productId]: value }; };
    setSections(put(next.sections)); setBundles(put(next.bundles));
  };

  const selectSupplier = (supplier: SupplierRecord) => {
    setSupplierId(supplier.id);
    const { kept, removed } = linesFromSupplier(quantities, everyProduct, supplier);
    setQuantities(kept);
    for (const id of Object.keys(quantities)) if (kept[id] === undefined) setWeighed(id, {});
    setSupplierNotice(removedBySupplierNotice(removed, supplier.name));
    setCategory('All'); setShowSupplierPicker(false);
  };

  const addSupplier = async () => {
    const name = supplierName.trim();
    const session = appSession.current;
    if (!name || !session || addingSupplier) return;
    setAddingSupplier(true);
    setError('');
    try {
      const supplier = await createSupplier(session, { name, categories: supplierCategories, productIds: supplierProductIds });
      setSuppliers((current) => [...current, supplier].sort((left, right) => left.name.localeCompare(right.name)));
      selectSupplier(supplier);
      setSupplierCategories([]); setSupplierProductIds([]);
      setSupplierName('');
    } catch (createError: unknown) {
      setError(createError instanceof Error ? createError.message : 'Could not add supplier.');
    } finally {
      setAddingSupplier(false);
    }
  };

  const toggleProduct = (product: ProductRecord) => {
    setQuantities((current) => {
      if (Object.prototype.hasOwnProperty.call(current, product.id)) {
        const next = { ...current };
        delete next[product.id];
        return next;
      }
      // Aluminium is weighed: its kg is typed, not assumed.
      return { ...current, [product.id]: isFinishStock(product) ? '' : '1' };
    });
    setWeighed(product.id, {});
    if (error) setError('');
  };

  const continueToQuantity = () => {
    if (!supplierId) {
      setError('Choose a supplier to continue.');
      return;
    }
    if (!purchaseItems.length) {
      setError('Add at least one product to continue.');
      return;
    }
    setError('');
    setStep(2);
  };

  const continueToReview = () => {
    if (!purchaseItems.length || !linesValid) {
      setError('Check quantities and purchase prices before reviewing this purchase.');
      return;
    }
    setError('');
    setStep(3);
  };

  const savePurchase = async () => {
    const session = appSession.current;
    if (!session || !supplierId || !purchaseItems.length || !linesValid || saving || attachmentBusy || submitting.current || receiptVisible || !paymentValid || draftCandidate) return;
    submitting.current = true;
    setSaveOutcome(null);
    setSaving(true);
    setError('');
    try {
      const savedPurchase = await createPurchase(session, {
        requestId: saveRequestId, amountPaid: paymentAmount, ...(paymentMode !== 'full' && dueDate ? { dueDate } : {}),
        supplierId,
        attachment,
        chargeGst,
        paymentMethod: paymentMethod as 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER' | 'OTHER',
        purchaseDate: dayToTimestamp(purchaseDay || dateKey(new Date())),
        ...(invoiceNumber.trim() ? { invoiceNumber: invoiceNumber.trim() } : {}),
        items: purchaseItems.map(({ product, quantity, price }) => ({
          productId: product.id,
          quantity: String(quantity),
          ...weighedInput(product, weighed(product.id)),
          purchasePrice: price.toFixed(2),
        })),
      });
      stopDraftWrites();
      await clearDraft(session, 'purchase').catch(() => setDraftStorageError('Transaction saved, but the draft could not be cleared. Check Activity before restoring it.'));
      const refreshedInventory = await fetchInventory(session).catch(() => null);
      if (refreshedInventory) savedBalancesForNext.current = Object.fromEntries(refreshedInventory.map((item) => [item.productId, Number(item.quantity)]));
      const savedBalances = refreshedInventory ? new Map(refreshedInventory.map((item) => [item.productId, Number(item.quantity)])) : null;
      setReceiptData({ syncState: savedPurchase.syncState, syncError: savedPurchase.syncError, attachment: savedPurchase.attachment, id: savedPurchase.id, kind: 'purchase', date: savedPurchase.purchaseDate, invoice: savedPurchase.invoiceNumber, chargeGst: savedPurchase.chargeGst, documentNumber: savedPurchase.documentNumber, contact: savedPurchase.supplier.name, contactPhone: savedPurchase.supplier.phone, contactAddress: savedPurchase.supplier.address, total: savedPurchase.total, subtotal: savedPurchase.subtotal, taxTotal: savedPurchase.taxTotal, amountPaid: savedPurchase.amountPaid, dueDate: savedPurchase.dueDate, payments: savedPurchase.payments,  items: savedPurchase.items.map((item) => ({ id: item.id, lineKey: savedLineKey('purchase', item), name: products.find((product) => product.id === item.productId)?.name ?? 'Product', sku: products.find((product) => product.id === item.productId)?.sku, quantity: Number(item.quantity), sections: item.sections, bundles: item.bundles, label: formatUnitLabel(products.find((product) => product.id === item.productId)?.unit ?? 'PIECE'), unit: products.find((product) => product.id === item.productId)?.unit ?? 'PIECE', price: item.purchasePrice == null ? undefined : Number(item.purchasePrice), gstRate: item.gstRate, taxAmount: item.taxAmount, lineTotal: item.lineTotal, stockUnit: products.find((product) => product.id === item.productId)?.unit, stockAfter: savedBalances?.get(item.productId) })) });
      setReceiptVisible(true);
    } catch (saveError: unknown) {
      setSaveOutcome(saveError instanceof ApiError && saveError.status >= 400 && saveError.status < 500 && saveError.status !== 408 ? 'rejected' : 'unknown');
      setError(saveError instanceof Error ? saveError.message : 'Could not record purchase.');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const goBack = () => {
    if (submitting.current) return;
    if (step > 1) setStep(step === 3 ? 2 : 1);
    else if (hasChanges) setLeaveConfirm(true);
    else router.back();
  };

  // A supplier that is gone from the list counts as not chosen.
  const saveBlock = saveBlocker({ contact: 'supplier', hasContact: Boolean(selectedSupplier), itemCount: purchaseItems.length });

  if (loading) {
    return (
      <AppScreen style={styles.centered}>
        <ActivityIndicator size="large" color={appColors.primary} />
        <Text style={styles.helperText}>Loading products and suppliers</Text>
      </AppScreen>
    );
  }

  return (
    <AppScreen>
      <View style={styles.screen}>
        <View style={styles.header}>
          <View style={styles.headerTop}>
            <BackButton onPress={goBack} style={styles.backButton} />
            <View style={styles.headerCopy}>
              <Text style={styles.title}>{step === 3 ? 'Review purchase' : 'New purchase'}</Text>
              {step === 3 ? <Text style={styles.subtitle}>{`DRAFT · ${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase()}`}</Text> : null}
            </View>
            {hasChanges ? <Pressable accessibilityRole="button" accessibilityLabel="Discard purchase" disabled={saving} onPress={() => { if (!submitting.current) setLeaveConfirm(true); }} style={styles.discardButton}><Text style={styles.discardText}>Discard</Text></Pressable> : <View style={styles.discardButton} />}
          </View>
          <View style={styles.steps}>
            {(['Products', 'Quantity', 'Review'] as const).map((label, index) => {
              const value = (index + 1) as 1 | 2 | 3;
              const completed = step > value;
              const active = step === value;
              return (
                <Pressable key={label} onPress={() => { if (value < step) setStep(value); }} style={styles.step}>
                  <View style={[styles.stepNumber, active && styles.stepActive, completed && styles.stepComplete]}>
                    <Text style={[styles.stepNumberText, (active || completed) && styles.stepNumberTextActive]}>{completed ? '✓' : value}</Text>
                  </View>
                  <Text style={[styles.stepLabel, active && styles.stepLabelActive]}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
        {/* Edge-to-edge Android no longer shrinks the window for the keyboard, so padding is applied on both platforms. */}
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <ScrollView pointerEvents={saving ? 'none' : 'auto'} style={{ flex: 1 }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          {draftStorageError ? <Text accessibilityRole="alert" style={styles.error}>{draftStorageError}</Text> : null}
          {draftCandidate ? <View style={styles.reviewCard}><Text style={styles.sectionTitle}>Continue your saved draft?</Text><Text style={styles.productMeta}>{draftCandidate.contactName || 'No contact selected'} · {Object.keys(draftCandidate.quantities).length} items · {formatDateTime(draftCandidate.updatedAt)}</Text><View style={{ flexDirection: 'row', gap: 18, marginTop: 12 }}><Pressable accessibilityRole="button" onPress={restoreDraft} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={styles.changeText}>Restore draft</Text></Pressable><Pressable accessibilityRole="button" onPress={() => void discardStoredDraft()} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={styles.changeText}>Discard saved draft</Text></Pressable></View></View> : null}
          {supplierNotice ? <View style={styles.notice}><Text style={[styles.noticeText, { flex: 1 }]}>{supplierNotice}</Text><Pressable accessibilityRole="button" accessibilityLabel="Dismiss" hitSlop={8} onPress={() => setSupplierNotice('')}><Text style={styles.changeText}>OK</Text></Pressable></View> : null}
          <TransactionSaveNotice kind="purchase" saving={saving} outcome={saveOutcome} error={error} onEdit={() => setStep(2)} onActivity={() => router.push('/(tabs)/activity')} />
          {selectedSupplier && !showSupplierPicker ? (
            <View style={styles.selectedSupplier}>
              <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.supplierGlyph}>▰</Text>
              <Text numberOfLines={1} style={styles.selectedSupplierName}>Supplier · {selectedSupplier.name}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`Change supplier, now ${selectedSupplier.name}`} hitSlop={8} onPress={() => setShowSupplierPicker(true)} style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 }}><Text style={styles.changeText}>Change</Text></Pressable>
            </View>
          ) : (
            <View style={styles.supplierSection}>
              <Text style={styles.sectionTitle}>Choose supplier</Text>
              <TextInput accessibilityLabel="Search suppliers" value={supplierSearch} onChangeText={setSupplierSearch} placeholder="Search supplier or recent names" placeholderTextColor="#7A817E" style={styles.input} />
              {capResults(filteredSuppliers).shown.map((supplier) => (
                <Pressable key={supplier.id} accessibilityRole="button" accessibilityState={{ selected: supplier.id === supplierId }} onPress={() => selectSupplier(supplier)} style={[styles.supplierOption, supplier.id === supplierId && styles.supplierOptionSelected]}>
                  <View style={styles.personGlyph}><Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.personGlyphText}>▰</Text></View>
                  <View style={styles.supplierOptionCopy}>
                    <Text style={styles.supplierOptionName}>{supplier.name}</Text>
                    <Text style={styles.supplierOptionMeta}>{supplier.phone || supplier.contactName || 'Supplier'}</Text>
                  </View>
                  {supplier.id === supplierId ? <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.selectedMark}>✓</Text> : null}
                </Pressable>
              ))}
              {filteredSuppliers.length > 50 ? <Text style={styles.helperText}>{moreResultsHint(filteredSuppliers.length - 50)}</Text> : null}
              {supplierName.trim() ? <SupplierCatalogFields products={products} categories={supplierCategories} productIds={supplierProductIds} onChange={(categories, productIds) => { setSupplierCategories(categories); setSupplierProductIds(productIds); }} /> : null}
              <View style={styles.addSupplierRow}>
                <TextInput accessibilityLabel="New supplier name" value={supplierName} onChangeText={setSupplierName} placeholder="New supplier name" placeholderTextColor="#7A817E" style={[styles.input, styles.newSupplierInput]} returnKeyType="done" />
                <Pressable accessibilityRole="button" accessibilityLabel="Add supplier" accessibilityState={{ disabled: !supplierName.trim() || addingSupplier }} disabled={!supplierName.trim() || addingSupplier} onPress={() => void addSupplier()} style={[styles.smallButton, (!supplierName.trim() || addingSupplier) && styles.disabled]}>
                  <Text style={styles.smallButtonText}>{addingSupplier ? 'Adding…' : 'Add'}</Text>
                </Pressable>
              </View>
            </View>
          )}

          {step === 1 ? (
            <>
              <View style={styles.searchWrap}>
                <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.searchIcon}>⌕</Text>
                <TextInput accessibilityLabel="Search products" value={productSearch} onChangeText={setProductSearch} placeholder="Name, SKU, barcode or material" placeholderTextColor="#7A817E" style={styles.search} autoCapitalize="none" />
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryList}>
                {categories.map((value) => (
                  <Pressable key={value} accessibilityRole="button" accessibilityLabel={`Category ${value}`} accessibilityState={{ selected: category === value }} onPress={() => setCategory(value)} style={[styles.categoryChip, category === value && styles.categorySelected]}>
                    <Text style={[styles.categoryText, category === value && styles.categoryTextSelected]}>{value}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              <View style={styles.sectionHeading}>
                <Text style={styles.sectionTitle}>Products received</Text>
                <Text style={styles.count}>{purchaseItems.length} selected</Text>
              </View>
              {capResults(filteredProducts).shown.map((product) => {
                const quantity = quantities[product.id];
                const selected = Object.prototype.hasOwnProperty.call(quantities, product.id);
                return (
                  <Pressable key={product.id} accessibilityRole="button" accessibilityState={{ selected }} onPress={() => toggleProduct(product)} style={[styles.productCard, selected && styles.productCardSelected]}>
                    <View style={styles.productTop}>
                      <View style={styles.productGlyph}><Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.productGlyphText}>⌁</Text></View>
                      <View style={styles.productCopy}>
                        <Text style={styles.productName}>{product.name}</Text>
                        <Text style={styles.productMeta}>{product.category ? `${product.category} · ` : ''}{product.sku}</Text>
                      </View>
                      <View style={[styles.addProductButton, selected && styles.addProductSelected]}>
                        <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={[styles.addProductText, selected && styles.addProductTextSelected]}>{selected ? '✓' : '+'}</Text>
                      </View>
                    </View>
                    <View style={styles.productFacts}>
                      <View style={styles.stockFact}>
                        <Text style={styles.stockValue}>{formatQuantity(stock[product.id] ?? 0, product.unit)}</Text>
                        <Text style={styles.factLabel}>Current stock</Text>
                      </View>
                      <View style={styles.priceFact}>
                        <Text style={styles.factLabel}>BUY / {formatUnitLabel(product.unit)}</Text>
                        <Text style={styles.priceValue}>{product.purchasePrice == null ? HIDDEN_COST : formatMoney(Number(product.purchasePrice))}</Text>
                      </View>
                    </View>
                    {selected ? <Text style={styles.addedText}>{isFinishStock(product) && !quantity ? 'Added · enter kg and sections next' : `Added · ${formatQuantity(quantity, product.unit)}`}</Text> : null}
                  </Pressable>
                );
              })}
              {filteredProducts.length > 50 ? <Text style={styles.helperText}>{moreResultsHint(filteredProducts.length - 50)}</Text> : null}
              {!filteredProducts.length ? <Text style={styles.empty}>{!supplierId ? 'Choose a supplier to see available products.' : products.length ? 'No matching items for this supplier. Only products on the supplier’s list are shown; edit its categories or products in People.' : 'No products yet.'}</Text> : null}
              {!filteredProducts.length && supplierId && can('products.create') ? <Pressable accessibilityRole="link" onPress={() => router.push('/product/new')} style={[styles.measureLink, { alignSelf: 'center', padding: 12 }]}><Text style={styles.measureText}>Create a product ›</Text></Pressable> : null}
            </>
          ) : null}

          {step === 2 ? (
            <>
              <View style={styles.sectionHeading}>
                <View style={{ flex: 1 }}><Text style={styles.sectionTitle}>Quantity & purchase price</Text><Text style={styles.helperText}>{purchaseRateNote(chargeGst)}</Text></View>
                <Pressable onPress={() => setStep(1)}><Text style={styles.changeText}>Add item</Text></Pressable>
              </View>
              {purchaseItems.map(({ product, quantity, price }) => {
                const invalidPrice = price <= 0;
                const invalidQuantity = quantity <= 0 || (product.unit === 'PIECE' && !Number.isInteger(quantity));
                const sectionsProblem = weighedError(product, weighed(product.id));
                const notSupplied = !supplierOffersProduct(selectedSupplier, product, everyProduct);
                return (
                  <View key={product.id} style={[styles.quantityCard, (invalidPrice || invalidQuantity || sectionsProblem || notSupplied) && styles.quantityCardInvalid]}>
                    <View style={styles.productTop}>
                      <View style={styles.productCopy}>
                        <Text style={styles.productName}>{product.name}</Text>
                        <Text style={styles.productMeta}>{product.sku} · Stock {formatQuantity(stock[product.id] ?? 0, product.unit)}</Text>
                      </View>
                      <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${product.name}`} hitSlop={12} onPress={() => toggleProduct(product)}><Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.removeText}>×</Text></Pressable>
                    </View>
                    <View style={styles.inputRow}>
                      <View style={styles.field}>
                        <Text style={styles.fieldLabel}>{bundles[product.id] ? 'Total of bundles' : isFinishStock(product) ? 'Weight · kg' : `Quantity · ${formatUnitLabel(product.unit)}`}</Text>
                        {bundles[product.id] ? <Text style={[styles.numberInput, { paddingVertical: 12, backgroundColor: '#F0F2F1' }]}>{formatQuantity(quantity, 'KG')}</Text> : <TextInput accessibilityLabel={`${product.name} received quantity`} value={quantities[product.id] ?? ''} onChangeText={(value) => changeQuantity(product.id, value)} keyboardType="decimal-pad" style={styles.numberInput} />}
                      </View>
                      <View style={styles.field}>
                        <Text style={styles.fieldLabel}>Buy rate / {formatUnitLabel(product.unit)}{chargeGst ? ' · before GST' : ''}</Text>
                        <TextInput accessibilityLabel={`${product.name} purchase price`} value={prices[product.id] ?? (product.purchasePrice == null ? '' : String(product.purchasePrice))} onChangeText={(value) => changePrice(product.id, value)} placeholder="0.00" keyboardType="decimal-pad" style={styles.numberInput} />
                      </View>
                    </View>
                    {isFinishStock(product) ? <BundleFields finishId={product.finishId!} finishName={product.name.replace(/^Aluminium /, '')} products={everyProduct} quantity={quantities[product.id] ?? ''} sections={sections[product.id]} bundles={bundles[product.id]} onChange={({ quantity: kg, ...typed }) => { setQuantities((current) => ({ ...current, [product.id]: kg })); setWeighed(product.id, typed); if (error) setError(''); }} showErrors /> : null}
                    {invalidQuantity ? <Text style={styles.invalidText}>{quantity <= 0 ? 'Enter a quantity greater than zero.' : 'Enter a whole number of pieces.'}</Text> : null}
                    {invalidPrice ? <Text style={styles.invalidText}>Enter a valid purchase price.</Text> : null}
                    {notSupplied ? <Text style={styles.invalidText}>{selectedSupplier ? NOT_FROM_SUPPLIER : 'Choose a supplier for this purchase.'}</Text> : null}
                    {product.unit === 'SQUARE_FOOT' ? (
                      <Pressable onPress={() => router.push(`/calculator/glass?productId=${encodeURIComponent(product.id)}&for=purchase`)} style={styles.measureLink}>
                        <Text style={styles.measureText}>Calculate from glass dimensions ›</Text>
                      </Pressable>
                    ) : null}
                    <View style={styles.lineTotal}>
                      <Text style={styles.lineTotalLabel}>{chargeGst ? 'Line total · before GST' : 'Line total'}</Text><Text style={styles.lineTotalValue}>{formatMoney(Math.max(0, quantity * price))}</Text>
                    </View>
                    {purchaseLineTax(quantity, price, product.gstRate, chargeGst) ? <Text style={styles.helperText}>{purchaseLineTax(quantity, price, product.gstRate, chargeGst)}</Text> : null}
                  </View>
                );
              })}
              {!purchaseItems.length ? <Text style={styles.empty}>Add a product before entering quantities.</Text> : null}
            </>
          ) : null}

          {step === 3 ? (
            <>
              <Pressable onPress={() => setShowSupplierPicker(true)} style={styles.reviewSupplier}>
                <View style={styles.personGlyph}><Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.personGlyphText}>▰</Text></View>
                <View style={styles.supplierOptionCopy}>
                  <Text style={styles.supplierOptionMeta}>Supplier</Text>
                  <Text style={styles.supplierOptionName}>{selectedSupplier?.name ?? 'Select supplier'}</Text>
                  <Text style={styles.supplierOptionMeta}>{selectedSupplier?.phone ?? ''}</Text>
                </View>
                <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.chevron}>›</Text>
              </Pressable>
              <View style={styles.reviewHeading}><Text style={styles.sectionTitle}>Items · {purchaseItems.length}</Text><Pressable onPress={() => setStep(1)}><Text style={styles.changeText}>+ Add item</Text></Pressable></View>
              {purchaseItems.map(({ product, quantity, price }) => (
                <View key={product.id} style={styles.reviewCard}>
                  <Text style={styles.productName}>{product.name}</Text>
                  <Text style={styles.productMeta}>{product.sku}</Text>
                  <View style={styles.reviewLine}>
                    <Text style={styles.reviewQuantity}>{formatQuantity(quantity, product.unit)} × {formatMoney(price)} / {formatUnitLabel(product.unit)}</Text>
                    <Text style={styles.reviewTotal}>{formatMoney(quantity * price)}</Text>
                  </View>
                  <SectionLines {...typedWeighed(weighed(product.id), everyProduct)} />
                  <Text style={styles.projectedStock}>Stock after saving: {formatQuantity((stock[product.id] ?? 0) + quantity, product.unit)}</Text>
                </View>
              ))}
              <View style={styles.invoiceCard}>
                <Text style={styles.sectionTitle}>Invoice details</Text>
                <Text style={styles.fieldLabel}>Invoice number · optional</Text>
                <TextInput accessibilityLabel="Supplier invoice number" value={invoiceNumber} onChangeText={setInvoiceNumber} placeholder="Enter supplier invoice number" placeholderTextColor="#7A817E" style={styles.input} maxLength={80} />
              </View>
              <PurchaseAttachment value={attachment} onChange={(value) => { setAttachment(value); setError(''); }} onBusy={setAttachmentBusy} disabled={saving} />
              <Text style={{ color: '#43554B', fontSize: 13, fontWeight: '700', marginTop: 12 }}>Purchase date · supplier&apos;s bill date</Text>
              <DatePicker value={purchaseDay} onChange={setPurchaseDay} maximumDate={dateKey(new Date())} title="Select purchase date" clearLabel="Use today" />
              <TransactionFinanceFields kind="purchase" subtotal={subtotal} tax={taxTotal} total={total} chargeGst={chargeGst} gstSwitch={<ChargeGstSwitch kind="purchase" value={chargeGst} onChange={setChargeGst} shop={null} disabled={saving} />} mode={paymentMode} onMode={setPaymentMode} paid={paidInput} onPaid={setPaidInput} dueDate={dueDate} onDueDate={setDueDate} method={paymentMethod} onMethod={(value) => setPaymentMethod(value as string)} />
            </>
          ) : null}
        </ScrollView>
        <View style={styles.footer}>
          <FormError message={saving ? '' : error} />
          {step === 1 ? (
            <Pressable onPress={continueToQuantity} style={styles.submitButton}><Text style={styles.submitText}>Continue · {purchaseItems.length} item{purchaseItems.length === 1 ? '' : 's'}</Text></Pressable>
          ) : step === 2 ? (
            <Pressable onPress={continueToReview} style={styles.submitButton}><Text style={styles.submitText}>Review purchase · {formatMoney(total)}</Text></Pressable>
          ) : (
            <>
            {saveBlock ? <Text accessibilityRole="alert" style={[styles.invalidText, { marginTop: 0, marginBottom: 8 }]}>{saveBlock}</Text> : null}
            <Pressable disabled={Boolean(saveBlock) || !linesValid || saving || attachmentBusy || !paymentValid || Boolean(draftCandidate)} onPress={() => void savePurchase()} style={[styles.submitButton, (Boolean(saveBlock) || !linesValid || saving || attachmentBusy || !paymentValid || Boolean(draftCandidate)) && styles.disabled]}>
              <Text style={styles.submitText}>{transactionSaveLabel({ busy: attachmentBusy ? 'Preparing file…' : undefined, saving, outcome: saveOutcome, savingLabel: 'Saving purchase…', saveLabel: `Save purchase · ${formatMoney(total)}` })}</Text>
            </Pressable>
            </>
          )}
        </View>
        </KeyboardAvoidingView>
        <Modal statusBarTranslucent visible={receiptVisible} animationType="slide" onRequestClose={() => { setReceiptVisible(false); router.back(); }}>
          {receiptData ? <TransactionReceipt inModal data={receiptData} onBack={() => { setReceiptVisible(false); router.back(); }} onView={() => { setReceiptVisible(false); router.replace(`/purchase/${receiptData.id}`); }} onNew={() => { discardDraftWrites.current = false; setReceiptVisible(false); router.replace(`/purchase/create`); setQuantities({}); setSections({}); setBundles({}); setAttachment(undefined); setStep(1); setReceiptData(null); setSaveOutcome(null); setSaveRequestId(requestKey()); setPaymentMode('credit'); setChargeGst(false); setPaidInput(''); setDueDate(''); setPurchaseDay(dateKey(new Date())); setSupplierId(''); setSupplierCategories([]); setSupplierProductIds([]); setInvoiceNumber(''); setShowSupplierPicker(true); if (savedBalancesForNext.current) setStock(savedBalancesForNext.current); }} /> : null}
        </Modal>
        <ConfirmationDialog
          visible={leaveConfirm}
          {...discardBillDialog('purchase', { contactName: selectedSupplier?.name, itemCount: purchaseItems.length, hasFile: Boolean(attachment) })}
          onCancel={() => setLeaveConfirm(false)}
          onConfirm={() => { stopDraftWrites(); if (appSession.current) void clearDraft(appSession.current, 'purchase'); setLeaveConfirm(false); router.back(); }}
        />
      </View>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  centered: { justifyContent: 'center', alignItems: 'center', gap: 12 },
  screen: { flex: 1, backgroundColor: '#F5F5F5' },
  header: { backgroundColor: '#FFFFFF', borderBottomWidth: 1, borderBottomColor: '#E1E1E1' },
  headerTop: { minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20 },
  backButton: { marginRight: 12 },
  headerCopy: { flex: 1 },
  title: { color: '#1D2B25', fontSize: 22, fontWeight: '800' },
  subtitle: { color: '#737B77', fontSize: 11, marginTop: 3, letterSpacing: 0.2 },
  discardButton: { minWidth: 64, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' },
  discardText: { color: '#A74737', fontSize: 14, fontWeight: '700' },
  steps: { minHeight: 48, flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', paddingHorizontal: 9 },
  step: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  stepNumber: { width: 28, height: 28, borderRadius: 14, backgroundColor: '#F0F0F0', alignItems: 'center', justifyContent: 'center' },
  stepActive: { backgroundColor: '#176B50' },
  stepComplete: { backgroundColor: '#176B50' },
  stepNumberText: { color: '#737B77', fontSize: 12, fontWeight: '700' },
  stepNumberTextActive: { color: '#FFFFFF' },
  stepLabel: { color: '#737B77', fontSize: 12 },
  stepLabelActive: { color: '#176B50', fontWeight: '800' },
  content: { padding: 17, paddingBottom: 24, backgroundColor: '#F5F5F5' },
  helperText: { color: '#737B77', fontSize: 12, lineHeight: 17, marginTop: 4 },
  error: { color: '#A74737', backgroundColor: '#FBECEA', borderRadius: 11, padding: 12, fontSize: 12, marginBottom: 12 },
  selectedSupplier: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 9, backgroundColor: '#FFFFFF', borderRadius: 13, paddingHorizontal: 13, marginBottom: 14 },
  supplierGlyph: { color: '#176B50', fontSize: 20 },
  selectedSupplierName: { color: '#24332A', fontSize: 12, fontWeight: '600', flex: 1 },
  changeText: { color: '#176B50', fontSize: 12, fontWeight: '800' },
  supplierSection: { padding: 14, backgroundColor: '#FFFFFF', borderRadius: 14, marginBottom: 14, borderWidth: 1, borderColor: '#E1E1E1' },
  sectionTitle: { color: '#24332A', fontSize: 16, fontWeight: '800' },
  input: { minHeight: 47, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 11, paddingHorizontal: 12, color: '#24332A', fontSize: 13, marginTop: 10 },
  supplierOption: { minHeight: 57, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: 1, borderBottomColor: '#EEEEEE', paddingVertical: 8 },
  supplierOptionSelected: { backgroundColor: '#F2F8F5' },
  personGlyph: { width: 36, height: 36, borderRadius: 11, backgroundColor: '#E7F2ED', alignItems: 'center', justifyContent: 'center' },
  personGlyphText: { color: '#176B50', fontSize: 18 },
  supplierOptionCopy: { flex: 1 },
  supplierOptionName: { color: '#24332A', fontSize: 13, fontWeight: '700' },
  supplierOptionMeta: { color: '#737B77', fontSize: 10, marginTop: 3 },
  selectedMark: { color: '#176B50', fontSize: 17, fontWeight: '800', paddingHorizontal: 8 },
  addSupplierRow: { flexDirection: 'row', gap: 8, marginTop: 7 },
  newSupplierInput: { flex: 1, marginTop: 0 },
  smallButton: { minWidth: 59, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: '#176B50', paddingHorizontal: 12 },
  smallButtonText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  searchWrap: { minHeight: 52, flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFFFF', borderColor: '#E1E1E1', borderWidth: 1, borderRadius: 13, paddingHorizontal: 13, marginBottom: 13 },
  searchIcon: { color: '#737B77', fontSize: 25, marginRight: 8 },
  search: { flex: 1, color: '#24332A', fontSize: 14, paddingVertical: 11 },
  categoryList: { gap: 8, paddingBottom: 12 },
  categoryChip: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 13, backgroundColor: '#FFFFFF', borderRadius: 11, borderWidth: 1, borderColor: '#E1E1E1' },
  categorySelected: { backgroundColor: '#176B50', borderColor: '#176B50' },
  categoryText: { color: '#737B77', fontSize: 12, fontWeight: '600' },
  categoryTextSelected: { color: '#FFFFFF', fontWeight: '700' },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 3, marginBottom: 10 },
  count: { color: '#737B77', fontSize: 11 },
  productCard: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 16, padding: 13, marginBottom: 10 },
  productCardSelected: { borderColor: '#176B50', borderWidth: 1.5 },
  productTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  productGlyph: { width: 42, height: 42, borderRadius: 11, backgroundColor: '#F3F3F3', alignItems: 'center', justifyContent: 'center' },
  productGlyphText: { color: '#65716B', fontSize: 23 },
  productCopy: { flex: 1, minWidth: 0 },
  productName: { color: '#24332A', fontSize: 14, fontWeight: '800' },
  productMeta: { color: '#737B77', fontSize: 10, marginTop: 4 },
  addProductButton: { width: 39, height: 39, borderRadius: 12, backgroundColor: '#E7F2ED', alignItems: 'center', justifyContent: 'center' },
  addProductSelected: { backgroundColor: '#176B50' },
  addProductText: { color: '#176B50', fontSize: 24, lineHeight: 28 },
  addProductTextSelected: { color: '#FFFFFF', fontSize: 18 },
  productFacts: { flexDirection: 'row', gap: 8, marginTop: 12 },
  stockFact: { flex: 1 },
  priceFact: { flex: 1 },
  stockValue: { color: '#176B50', fontSize: 12, fontWeight: '800' },
  factLabel: { color: '#737B77', fontSize: 10, marginTop: 4 },
  priceValue: { color: '#24332A', fontSize: 12, fontWeight: '700', marginTop: 4 },
  addedText: { color: '#176B50', fontSize: 11, fontWeight: '700', marginTop: 11 },
  quantityCard: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 15, padding: 14, marginBottom: 11 },
  quantityCardInvalid: { borderColor: '#D9877B', backgroundColor: '#FFFCFB' },
  removeText: { color: '#A74737', fontSize: 25, paddingHorizontal: 5 },
  inputRow: { flexDirection: 'row', gap: 11, marginTop: 14 },
  field: { flex: 1, minWidth: 0 },
  fieldLabel: { color: '#737B77', fontSize: 10, fontWeight: '700', marginBottom: 6 },
  numberInput: { minHeight: 44, borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 10, backgroundColor: '#FFFFFF', color: '#24332A', paddingHorizontal: 10, fontSize: 14 },
  invalidText: { color: '#A74737', fontSize: 11, marginTop: 8 },
  measureLink: { alignSelf: 'flex-start', marginTop: 9 },
  measureText: { color: '#176B50', fontSize: 11, fontWeight: '700' },
  lineTotal: { flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: '#E9E9E9', marginTop: 12, paddingTop: 10 },
  lineTotalLabel: { color: '#737B77', fontSize: 11 },
  lineTotalValue: { color: '#24332A', fontSize: 13, fontWeight: '800' },
  empty: { color: '#737B77', backgroundColor: '#FFFFFF', borderRadius: 13, textAlign: 'center', padding: 17, fontSize: 12 },
  reviewSupplier: { minHeight: 84, flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: '#FFFFFF', borderRadius: 15, borderWidth: 1, borderColor: '#E1E1E1', padding: 13 },
  chevron: { color: '#737B77', fontSize: 24 },
  reviewHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 18, marginBottom: 10 },
  reviewCard: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 15, padding: 14, marginBottom: 10 },
  reviewLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 11 },
  reviewQuantity: { color: '#737B77', fontSize: 11, flex: 1 },
  reviewTotal: { color: '#24332A', fontSize: 15, fontWeight: '800' },
  projectedStock: { color: '#176B50', fontSize: 10, marginTop: 10 },
  invoiceCard: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 15, padding: 14, marginTop: 4 },
  totalCard: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#FFFFFF', borderRadius: 15, borderWidth: 1, borderColor: '#E1E1E1', padding: 15, marginTop: 10 },
  totalLabel: { color: '#24332A', fontSize: 15, fontWeight: '700' },
  totalValue: { color: '#176B50', fontSize: 22, fontWeight: '800' },
  footer: { paddingHorizontal: 17, paddingTop: 10, paddingBottom: 13, backgroundColor: '#FFFFFF', borderTopWidth: 1, borderTopColor: '#E1E1E1' },
  submitButton: { minHeight: 48, paddingHorizontal: 12, paddingVertical: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: '#176B50', borderRadius: 12 },
  submitText: { textAlign: 'center', flexShrink: 1, color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  disabled: { opacity: 0.5 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#FFF3DB', borderRadius: 11, padding: 12, marginBottom: 12 },
  noticeText: { color: '#5C4A1F', fontSize: 12, lineHeight: 17 },
  receiptBackdrop: { flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(20, 31, 25, 0.4)' },
  receiptCard: { maxHeight: '85%', padding: 20, backgroundColor: '#FFFFFF', borderRadius: 19 },
  receiptIcon: { alignSelf: 'center', width: 54, height: 54, borderRadius: 27, backgroundColor: '#E7F2ED', alignItems: 'center', justifyContent: 'center' },
  receiptCheck: { color: '#176B50', fontSize: 27, fontWeight: '800' },
  receiptTitle: { color: '#24332A', fontSize: 22, fontWeight: '800', textAlign: 'center', marginTop: 11 },
  receiptSubtitle: { color: '#737B77', fontSize: 12, textAlign: 'center', marginTop: 4, marginBottom: 14 },
  receiptBody: { maxHeight: 250, borderTopWidth: 1, borderTopColor: '#E1E1E1', borderBottomWidth: 1, borderBottomColor: '#E1E1E1', paddingVertical: 12, marginBottom: 14 },
  receiptText: { color: '#24332A', fontSize: 12, lineHeight: 22 },
});
