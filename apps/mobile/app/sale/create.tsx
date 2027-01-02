import { ProductThumbnail } from '@/components/product-photo';
import { DatePicker } from '@/components/date-picker';
import { dateKey, dayToTimestamp } from '@/services/date-limits';
import { capResults, matchesContactSearch, moreResultsHint } from '@/services/search-helpers';
import { editedPricesFromDraft, repeatLinePrice } from '@/services/draft-prices';
import { BackButton } from '@/components/back-button';
import { SaleReferencePhoto } from '@/components/sale-reference-photo';
import { discountError, isFinishStock, sellingUnitConversion, WALK_IN_PAYMENT_MESSAGE } from '@invento/shared';
import { TransactionFinanceFields, type DiscountMode } from '@/components/transaction-finance-fields';
import { ChargeGstSwitch } from '@/components/charge-gst-switch';
import { saleDiscountInput, transactionTotals, validDueDate, requestKey } from '@/services/transaction-accounting';
import { saveDraft, readDraft, clearDraft, type TransactionDraft } from '@/services/transaction-drafts';
import { discardBillDialog } from '@/services/unsaved-changes';
import { usePreventRemove } from 'expo-router/react-navigation';
import { ApiError } from '@/services/api';
import { TransactionReceipt, type ReceiptData } from '@/components/transaction-receipt';
import { savedLineKey } from '@/services/bill-lines';
import { TransactionSaveNotice } from '@/components/transaction-save-notice';
import { SectionFields } from '@/components/section-fields';
import { SectionLines } from '@/components/section-lines';
import { billableProducts, billStart, sectionDrafts, lineSectionsError, sectionsInput, typedSections, type SectionDraft } from '@/services/aluminium';
import { FormError } from '@/components/form-error';
import { transactionSaveLabel } from '@/services/save-label';
import { receiveMeasurement } from '@/services/measurement-handoff';
import { formatDateTime, formatMoney, formatQuantity } from '@/services/format';
import { chargeGstSwitch, saleGstDetails } from '@/services/gst';
import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { usePermissions } from '@/services/permissions';
import { OPTION_PRICE_ZERO, saveBlocker, stockShortfallFix } from '@/services/form-blockers';
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { AppScreen, ConfirmationDialog, appColors, formatUnitLabel } from '@/components/invento-ui';
import {
  appSession,
  createCustomer,
  createSale,
  fetchCustomers,
  fetchInventory,
  fetchProducts,
  fetchReceiptShop,
  fetchSale,
  type BusinessDetails,
  type CustomerRecord,
  type InventoryRecord,
  type ProductRecord,
  type SellingOption,
} from '@/services/api';

type PaymentMethod = 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER' | 'OTHER';
type RouteParams = { productId?: string | string[]; quantity?: string | string[]; saleId?: string | string[]; customerId?: string | string[] };

const paramValue = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;

export default function CreateSaleScreen() {
  const router = useRouter();
  const { can } = usePermissions();
  const params = useLocalSearchParams<RouteParams>();
  const initialProductId = paramValue(params.productId);
  const initialQuantity = paramValue(params.quantity);
  const repeatSaleId = paramValue(params.saleId);
  const initialCustomerId = paramValue(params.customerId);
  const [everyProduct, setProducts] = useState<ProductRecord[]>([]);
  // Sections are named under their finish, so the lists offer only what is billed.
  const products = useMemo(() => billableProducts(everyProduct), [everyProduct]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [stock, setStock] = useState<Record<string, number>>({});
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  /** Sections typed under aluminium finishes. */
  const [sections, setSections] = useState<Record<string, SectionDraft[]>>({});
  const [unitPrices, setUnitPrices] = useState<Record<string, string>>({});
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});
  const [sellingUnits, setSellingUnits] = useState<Record<string, string>>({});
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [customerId, setCustomerId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [category, setCategory] = useState('All');
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [showCustomerPicker, setShowCustomerPicker] = useState(true);
  const [stockOnly, setStockOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [paymentMode, setPaymentMode] = useState<'full' | 'partial' | 'credit'>('full');
  const [discountMode, setDiscountMode] = useState<DiscountMode>('amount');
  const [discountValue, setDiscountValue] = useState('');
  const [chargeGstOn, setChargeGstOn] = useState(false);
  const [shop, setShop] = useState<BusinessDetails | null>(null);
  const [paidInput, setPaidInput] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [saveRequestId, setSaveRequestId] = useState(requestKey);
  const [draftCandidate, setDraftCandidate] = useState<TransactionDraft | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const [draftStorageError, setDraftStorageError] = useState('');
  usePreventRemove(saving, () => {});
  const [addingCustomer, setAddingCustomer] = useState(false);
  const [error, setError] = useState('');
  const [receiptVisible, setReceiptVisible] = useState(false);
  const [leaveConfirm, setLeaveConfirm] = useState(false);
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null);
  const [saveOutcome, setSaveOutcome] = useState<'rejected' | 'unknown' | null>(null);
  const submitting = useRef(false);
  const discardDraftWrites = useRef(false);
  const savedBalancesForNext = useRef<Record<string, number> | null>(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [showAllCustomers, setShowAllCustomers] = useState(false);
  const [showAllProducts, setShowAllProducts] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [referenceImage, setReferenceImage] = useState<string | undefined>();
  /** A backdated sale day (YYYY-MM-DD); empty means today, so a screen left open past midnight never backdates. */
  const [saleDay, setSaleDay] = useState('');
  /** Notes for repeated lines whose earlier price differs from today's price. */
  const [repeatPriceNotes, setRepeatPriceNotes] = useState<Record<string, string>>({});
  /** The latest unsaved draft, written by the debounce or when the screen closes. */
  const pendingDraft = useRef<TransactionDraft | null>(null);

  const clearErrorOnEdit = () => { if (error) setError(''); };

  useEffect(() => {
    let active = true;
    const loadFormData = async () => {
      const session = appSession.current;
      if (!session) {
        setError('Sign in before recording a sale.');
        setLoading(false);
        return;
      }
      try {
        const [allProducts, inventoryData, customerData, shopData] = await Promise.all([
          fetchProducts(session),
          fetchInventory(session),
          fetchCustomers(session),
          // Only decides whether GST can be charged; the server checks it again.
          fetchReceiptShop(session).catch(() => null),
        ]);
        if (!active) return;
        setShop(shopData);
        setProducts(allProducts);
        const productData = billableProducts(allProducts);
        setCustomers(customerData);
        if (initialCustomerId && customerData.some((customer) => customer.id === initialCustomerId)) {
          setCustomerId(initialCustomerId);
          setShowCustomerPicker(false);
        }
        setStock(inventoryData.reduce<Record<string, number>>((balances, item: InventoryRecord) => {
          balances[item.productId] = Number(item.quantity);
          return balances;
        }, {}));
        // Only prices the person types are kept; every other line uses the product's current price.
        setPrices({});

        if (repeatSaleId) {
          const previous = await fetchSale(session, repeatSaleId);
          if (!active) return;
          setCustomerId(previous.customer.id);
          setShowCustomerPicker(false);
          setPaymentMethod(previous.paymentMethod as PaymentMethod);
          // A repeated sale keeps the earlier bill's GST choice.
          setChargeGstOn(previous.chargeGst !== false);
          const activeProductIds = new Set(productData.map((product) => product.id));
          const unavailable = previous.items.filter((item) => !activeProductIds.has(item.productId));
          const missingOption = previous.items.some((item) => item.sellingOptionId && !productData.find((entry) => entry.id === item.productId)?.sellingOptions?.some((entry) => entry.id === item.sellingOptionId));
          if (missingOption) throw new Error('A saved selling option is no longer available. Start a new sale and choose current options.');
          setSelectedOptions(previous.items.reduce<Record<string, string>>((values, item) => { if (item.sellingOptionId) values[item.productId] = item.sellingOptionId; return values; }, {}));
          setQuantities(previous.items.reduce<Record<string, string>>((values, item) => {
            if (activeProductIds.has(item.productId)) values[item.productId] = String(item.quantity);
            return values;
          }, {}));
          setSections(Object.fromEntries(previous.items.filter((item) => item.sections?.length && activeProductIds.has(item.productId)).map((item) => [item.productId, sectionDrafts(item.sections?.map(({ lengthFeet: _, ...row }) => row))])));
          setSellingUnits(previous.items.reduce<Record<string, string>>((values, item) => {
            if (activeProductIds.has(item.productId) && item.unit) values[item.productId] = item.unit;
            return values;
          }, {}));
          // A repeated bill starts from today's prices; a line whose earlier price differs says so.
          const notes: Record<string, string> = {};
          const unitPrices: Record<string, string> = {};
          for (const item of previous.items) {
            const product = productData.find((entry) => entry.id === item.productId);
            if (!product) continue;
            const line = repeatLinePrice(product, item);
            if (line.price !== undefined) unitPrices[product.id] = line.price;
            if (line.note) notes[product.id] = line.note;
          }
          setPrices(unitPrices);
          setRepeatPriceNotes(notes);
          if (unavailable.length) setError('Some items from that sale are no longer active and were not added.');
        } else if (initialProductId && billStart(initialProductId, allProducts)) {
          const start = billStart(initialProductId, allProducts)!;
          const weighed = isFinishStock(productData.find((product) => product.id === start.productId));
          if (start.sections) setSections({ [start.productId]: start.sections });
          setQuantities({ [start.productId]: initialQuantity && /^\d{0,9}(?:\.\d{0,3})?$/.test(initialQuantity) ? initialQuantity : weighed ? '' : '1' });
        }
      } catch (loadError: unknown) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Could not load sale details.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadFormData();
    return () => { active = false; };
  }, [initialCustomerId, initialProductId, initialQuantity, repeatSaleId]);

  const filteredCustomers = useMemo(() => {
    const query = customerSearch.trim().toLowerCase();
    if (!query && !showAllCustomers) return [];
    return customers.filter((customer) => matchesContactSearch(query, `${customer.name} ${customer.contactName ?? ''}`, customer.phone));
  }, [customerSearch, customers, showAllCustomers]);

  const categories = useMemo(
    () => ['All', ...new Set(products.map((product) => product.category?.trim()).filter((value): value is string => Boolean(value)))],
    [products],
  );
  const filteredProducts = useMemo(() => {
    const query = productSearch.trim().toLowerCase();
    if (!query && !showAllProducts) return [];
    return products.filter((product) =>
      (category === 'All' || product.category?.trim() === category) &&
      (!stockOnly || (stock[product.id] ?? 0) > 0) &&
      (!query || product.name.toLowerCase().includes(query) || product.sku.toLowerCase().includes(query) ||
        (product.barcode ?? '').toLowerCase().includes(query) || product.category?.toLowerCase().includes(query)),
    ).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }, [category, productSearch, products, stock, stockOnly, showAllProducts]);

  const shownCustomers = useMemo(() => capResults(filteredCustomers), [filteredCustomers]);
  const shownProducts = useMemo(() => capResults(filteredProducts), [filteredProducts]);
  const saleItems = useMemo(
    () => Object.keys(quantities).reverse().flatMap((productId) => {
      const product = products.find((entry) => entry.id === productId);
      if (!product) return [];
      const parsedQuantity = Number(quantities[product.id]);
      const quantity = Number.isFinite(parsedQuantity) ? parsedQuantity : 0;
      const option = product.sellingOptions?.find((entry) => entry.id === selectedOptions[product.id]);
      return [{ product, quantity, option, unit: option?.unit ?? sellingUnits[product.id] ?? product.unit, price: Number(option?.sellingPrice ?? prices[product.id] ?? product.sellingPrice) }];
    }),
    [prices, products, quantities, sellingUnits, selectedOptions],
  );
  const discountInput = saleDiscountInput(discountMode, discountValue);
  // A shop without a GSTIN cannot charge GST, whatever the switch was left at.
  const chargeGst = chargeGstOn && !chargeGstSwitch('sale', chargeGstOn, shop).disabled;
  const { subtotal, discount: discountTotal, tax: taxTotal, total } = transactionTotals(saleItems, discountInput, chargeGst);
  const discountProblem = discountError(subtotal.toFixed(2), discountInput);
  const paymentAmount = paymentMode === 'full' ? total.toFixed(2) : paymentMode === 'credit' ? '0.00' : paidInput;
  // Credit needs a named customer to collect from.
  const walkInCredit = Boolean(customers.find((customer) => customer.id === customerId)?.isWalkIn) && paymentMode !== 'full';
  const paymentValid = !discountProblem && !walkInCredit && (paymentMode !== 'partial' || (paidInput !== '' && Number(paidInput) > 0 && Number(paidInput) < total)) && validDueDate(paymentMode === 'full' ? '' : dueDate);
  const quantityError = (product: ProductRecord, quantity: number) => {
    if (quantity <= 0) return 'Enter a quantity greater than zero.';
    const option = product.sellingOptions?.find((entry) => entry.id === selectedOptions[product.id]);
    if (option && !Number.isInteger(quantity)) return 'Enter a whole number of options.';
    const selectedUnit = option?.unit ?? sellingUnits[product.id] ?? product.unit;
    const conversion = sellingUnitConversion(product.unit, product.piecesPerUnit, selectedUnit, option?.piecesPerUnit);
    if (!conversion) return 'This option needs a valid stock conversion. Edit the product.';
    const movement = quantity * (conversion.perOption ? 1 : Number(option?.quantity ?? 1)) * conversion.numerator / conversion.denominator;
    const stockQuantity = movement / (conversion.unit === 'PIECE' ? product.piecesPerUnit ?? 1 : 1);
    if (stockQuantity > (stock[product.id] ?? 0) + 1e-9) return `Only ${formatQuantity(stock[product.id] ?? 0, product.unit)} available.`;
    const pieces = movement * (conversion.unit === 'PIECE' ? 1 : product.piecesPerUnit ?? 1);
    if ((product.piecesPerUnit || product.unit === 'PIECE') && Math.abs(pieces - Math.round(pieces)) > 1e-8) return 'Enter a quantity representing whole pieces.';
    if (Math.abs(movement * 1000 - Math.round(movement * 1000)) > 1e-7) return 'This quantity needs more precision than the stock unit supports.';
    return '';
  };
  const stockUsed = (product: ProductRecord, quantity: number, option: SellingOption | undefined, unit: string) => {
    const conversion = sellingUnitConversion(product.unit, product.piecesPerUnit, unit, option?.piecesPerUnit);
    return conversion ? quantity * (conversion.perOption ? 1 : Number(option?.quantity ?? 1)) * conversion.numerator / conversion.denominator / (conversion.unit === 'PIECE' ? product.piecesPerUnit ?? 1 : 1) : 0;
  };
  const priceError = (price: number, option?: SellingOption) => (Number.isFinite(price) && price > 0 ? '' : option ? OPTION_PRICE_ZERO : 'Enter a selling price above zero.');
  /** Why a line can't be saved, or ''. Shown on the line and on its review card. */
  const lineError = (item: { product: ProductRecord; quantity: number; price: number; option?: SellingOption }) => quantityError(item.product, item.quantity) || lineSectionsError(item.product, sections[item.product.id]) || priceError(item.price, item.option);
  /** True when the line asks for more stock than the shop has. */
  const overStock = (item: { product: ProductRecord; quantity: number; option?: SellingOption; unit: string }) => item.quantity > 0 && stockUsed(item.product, item.quantity, item.option, item.unit) > (stock[item.product.id] ?? 0) + 1e-9;
  const quantitiesValid = saleItems.every((item) => !lineError(item));
  const hasChanges = Boolean(customerId || referenceImage) || saleItems.length > 0;
  const selectedCustomer = customers.find((customer) => customer.id === customerId);

  useEffect(() => {
    if (!hasChanges || receiptVisible || Platform.OS === 'web') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!submitting.current) setLeaveConfirm(true);
      return true;
    });
    return () => subscription.remove();
  }, [hasChanges, receiptVisible]);

  useEffect(() => {
    if (loading || draftReady || !appSession.current) return;
    let active = true;
    readDraft(appSession.current, 'sale').then((draft) => { if (active) setDraftCandidate(draft); }).catch(() => { if (active) setDraftStorageError('Could not read your saved draft.'); }).finally(() => { if (active) setDraftReady(true); });
    return () => { active = false; };
  }, [loading, draftReady]);

  const restoreDraft = () => {
    const draft = draftCandidate;
    if (!draft) return;
    const available = new Set(products.map((product) => product.id));
    setQuantities(Object.fromEntries(Object.entries(draft.quantities).filter(([id]) => available.has(id))));
    setSections(draft.sections ?? {});
    setReferenceImage(draft.referenceImage); setPrices(editedPricesFromDraft(draft, products)); setRepeatPriceNotes({}); setCustomerId(draft.contactId); setShowCustomerPicker(!draft.contactId); setStep(draft.step === 3 ? 3 : 1);
    setPaymentMode(draft.paymentMode); setPaidInput(draft.paidInput); setDueDate(draft.dueDate); setPaymentMethod(draft.paymentMethod as PaymentMethod); setSaveRequestId(draft.requestId); setSaveOutcome(draft.outcome);
    setSellingUnits(draft.sellingUnits ?? {}); setSelectedOptions(draft.selectedOptions ?? {}); setChargeGstOn(draft.chargeGst === true);
    setDiscountMode(draft.discountMode ?? 'amount'); setDiscountValue(draft.discountValue ?? '');
    setSaleDay(draft.billDay && draft.billDay < dateKey(new Date()) ? draft.billDay : '');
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
    try { await clearDraft(session, 'sale'); setDraftCandidate(null); setSaveRequestId(requestKey()); } catch { setDraftStorageError('Could not discard the saved draft. Please try again.'); }
  };
  useEffect(() => {
    const session = appSession.current;
    if (!session || !draftReady || draftCandidate || loading || saving || receiptVisible || !(Object.keys(quantities).length || customerId || referenceImage)) return;
    const draft: TransactionDraft = { version: 1, kind: 'sale', requestId: saveRequestId, updatedAt: new Date().toISOString(), contactId: customerId, contactName: selectedCustomer?.name ?? '', quantities, ...(Object.keys(sections).length ? { sections } : {}), prices, editedPricesOnly: true, sellingUnits, selectedOptions, referenceImage, chargeGst: chargeGstOn, ...(discountValue ? { discountMode, discountValue } : {}), ...(saleDay ? { billDay: saleDay } : {}), paymentMode, paidInput, dueDate, paymentMethod, step, outcome: saveOutcome };
    pendingDraft.current = draft;
    // Debounced: typing writes once it pauses; leaving the screen flushes the last draft below.
    const timer = setTimeout(flushDraft, 350);
    return () => clearTimeout(timer);
  }, [referenceImage, draftReady, draftCandidate, loading, saving, receiptVisible, quantities, sections, prices, sellingUnits, selectedOptions, customerId, selectedCustomer?.name, chargeGstOn, discountMode, discountValue, saleDay, paymentMode, paidInput, dueDate, paymentMethod, step, saveRequestId, saveOutcome]);
  // Flush once, when the screen closes.
  useEffect(() => () => flushDraft(), []);

  // Back from adding stock or creating a product: pick up the new stock and products.
  const focusedOnce = useRef(false);
  useFocusEffect(useCallback(() => {
    if (!focusedOnce.current) { focusedOnce.current = true; return; }
    const session = appSession.current;
    if (!session) return;
    let active = true;
    Promise.all([fetchProducts(session), fetchInventory(session)])
      .then(([productData, inventoryData]) => {
        if (!active) return;
        setProducts(productData);
        setStock(Object.fromEntries(inventoryData.map((item) => [item.productId, Number(item.quantity)])));
      })
      .catch(() => {});
    return () => { active = false; };
  }, []));

  // Applies a glass-calculator result when returning from the calculator.
  useFocusEffect(useCallback(() => {
    const measurement = receiveMeasurement('sale');
    if (measurement) setQuantities((current) => ({ ...current, [measurement.productId]: measurement.quantity }));
  }, []));

  const changeQuantity = (productId: string, value: string) => {
    if (!/^\d{0,9}(?:\.\d{0,3})?$/.test(value)) return;
    setQuantities((current) => ({ ...current, [productId]: value }));
    clearErrorOnEdit();
  };

  const changeSections = (productId: string, rows: SectionDraft[]) => {
    setSections((current) => ({ ...current, [productId]: rows }));
    clearErrorOnEdit();
  };

  const changePrice = (productId: string, value: string) => {
    if (!/^\d{0,10}(?:\.\d{0,2})?$/.test(value)) return;
    setPrices((current) => ({ ...current, [productId]: value }));
    setRepeatPriceNotes((current) => { if (!current[productId]) return current; const next = { ...current }; delete next[productId]; return next; });
    clearErrorOnEdit();
  };

  const addCustomer = async () => {
    const name = customerSearch.trim();
    const session = appSession.current;
    if (!name || !session || addingCustomer) return;
    setAddingCustomer(true);
    setError('');
    try {
      const customer = await createCustomer(session, name);
      setCustomers((current) => [...current, customer].sort((left, right) => left.name.localeCompare(right.name)));
      setCustomerId(customer.id);
      setShowCustomerPicker(false);
      setCustomerSearch('');
      setShowAllCustomers(false);
    } catch (createError: unknown) {
      setError(createError instanceof Error ? createError.message : 'Could not add customer.');
    } finally {
      setAddingCustomer(false);
    }
  };

  const saveSale = async () => {
    const session = appSession.current;
    if (!session || !customerId || !saleItems.length || !quantitiesValid || saving || photoBusy || submitting.current || receiptVisible || !paymentValid || draftCandidate) return;
    submitting.current = true;
    setSaveOutcome(null);
    setSaving(true);
    setError('');
    try {
      const savedSale = await createSale(session, {
        requestId: saveRequestId, amountPaid: paymentAmount, ...(paymentMode !== 'full' && dueDate ? { dueDate } : {}),
        ...discountInput,
        chargeGst,
        customerId,
        referenceImage,
        paymentMethod,
        saleDate: saleDay ? dayToTimestamp(saleDay) : new Date().toISOString(),
        items: saleItems.map(({ product, quantity, price, unit, option }) => ({
          productId: product.id,
          unit,
          sellingOptionId: option?.id,
          quantity: String(quantity),
          ...sectionsInput(product, sections[product.id]),
          sellingPrice: price.toFixed(2),
        })),
      });
      stopDraftWrites();
      await clearDraft(session, 'sale').catch(() => setDraftStorageError('Transaction saved, but the draft could not be cleared. Check Activity before restoring it.'));
      const refreshedInventory = await fetchInventory(session).catch(() => null);
      if (refreshedInventory) savedBalancesForNext.current = Object.fromEntries(refreshedInventory.map((item) => [item.productId, Number(item.quantity)]));
      const savedBalances = refreshedInventory ? new Map(refreshedInventory.map((item) => [item.productId, Number(item.quantity)])) : null;
      setReceiptData({ syncState: savedSale.syncState, syncError: savedSale.syncError, referenceImage: savedSale.referenceImage, gst: saleGstDetails(savedSale), chargeGst: savedSale.chargeGst, id: savedSale.id, kind: 'sale', date: savedSale.saleDate, invoice: savedSale.invoiceNumber, documentNumber: savedSale.documentNumber, contact: savedSale.customer.name, contactPhone: savedSale.customer.phone ?? selectedCustomer?.phone, contactAddress: savedSale.customer.address ?? selectedCustomer?.address, total: savedSale.total, subtotal: savedSale.subtotal, discountTotal: savedSale.discountTotal, discountPercent: savedSale.discountPercent, taxTotal: savedSale.taxTotal, amountPaid: savedSale.amountPaid, dueDate: savedSale.dueDate, payments: savedSale.payments, paymentMethod: savedSale.paymentMethod, items: savedSale.items.map((item) => ({ id: item.id, lineKey: savedLineKey('sale', item), name: products.find((product) => product.id === item.productId)?.name ?? 'Product', sku: products.find((product) => product.id === item.productId)?.sku, quantity: Number(item.quantity), sections: item.sections, label: item.optionName ?? formatUnitLabel(item.unit ?? products.find((product) => product.id === item.productId)?.unit ?? 'PIECE'), unit: item.optionName ? undefined : item.unit ?? products.find((product) => product.id === item.productId)?.unit ?? 'PIECE', price: item.sellingPrice == null ? undefined : Number(item.sellingPrice), gstRate: item.gstRate, taxAmount: item.taxAmount, lineTotal: item.lineTotal, discountAmount: item.discountAmount, hsnCode: item.hsnCode, stockUnit: products.find((product) => product.id === item.productId)?.unit, stockAfter: savedBalances?.get(item.productId) })) });
      setReceiptVisible(true);
    } catch (saveError: unknown) {
      setSaveOutcome(saveError instanceof ApiError && saveError.status >= 400 && saveError.status < 500 && saveError.status !== 408 ? 'rejected' : 'unknown');
      setError(saveError instanceof Error ? saveError.message : 'Could not record sale. Your sale is still here; review and retry.');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const goBack = () => {
    if (submitting.current) return;
    if (step > 1) {
      setStep(1);
      return;
    }
    if (hasChanges) setLeaveConfirm(true);
    else router.back();
  };

  const continueToReview = () => {
    if (!customerId) { setError('Choose a customer to continue.'); return; }
    if (!saleItems.length || !quantitiesValid) {
      setError('Check quantities and selling prices before reviewing this sale.');
      return;
    }
    setError('');
    setStep(3);
  };

  const changeSellingUnit = (product: ProductRecord, nextUnit: string) => {
    const currentUnit = sellingUnits[product.id] ?? product.unit;
    if (currentUnit === nextUnit) return;
    const size = product.piecesPerUnit ?? 1;
    const price = Number(prices[product.id] ?? product.sellingPrice);
    const nextPrice = unitPrices[`${product.id}:${nextUnit}`] ?? (nextUnit === 'PIECE' ? price / size : price * size).toFixed(2);
    setUnitPrices((current) => ({ ...current, [`${product.id}:${currentUnit}`]: price.toFixed(2) }));
    setSellingUnits((current) => ({ ...current, [product.id]: nextUnit }));
    setPrices((current) => ({ ...current, [product.id]: nextPrice }));
    setQuantities((current) => ({ ...current, [product.id]: '1' }));
    clearErrorOnEdit();
  };

  const toggleProduct = (product: ProductRecord) => {
    setQuantities((current) => {
      if (Object.prototype.hasOwnProperty.call(current, product.id)) {
        const next = { ...current };
        delete next[product.id];
        setSections((typed) => { if (typed[product.id] === undefined) return typed; const rest = { ...typed }; delete rest[product.id]; return rest; });
        return next;
      }
      // Aluminium is weighed: its kg is typed, not assumed.
      return { ...current, [product.id]: isFinishStock(product) ? '' : '1' };
    });
    clearErrorOnEdit();
  };

  const saveBlock = saveBlocker({ contact: 'customer', hasContact: Boolean(customerId), itemCount: saleItems.length });
  const stockFixLink = (productId: string, name: string) => {
    const fix = stockShortfallFix(stock[productId] !== undefined, can('inventory.adjust'));
    if (fix.kind === 'ask') return <Text style={styles.helperText}>{fix.message}</Text>;
    return <Pressable accessibilityRole="link" accessibilityLabel={`Add stock for ${name}`} onPress={() => fix.kind === 'adjust' ? router.push({ pathname: '/inventory/adjust', params: { productId } }) : router.push({ pathname: '/product/[id]', params: { id: productId } })} style={styles.measureLink}><Text style={styles.measureText}>Add stock ›</Text></Pressable>;
  };
  const createProductLink = () => <Pressable accessibilityRole="link" onPress={() => router.push('/product/new')} style={[styles.measureLink, { padding: 14, marginTop: 0 }]}><Text style={styles.measureText}>Create a product ›</Text></Pressable>;

  if (loading) {
    return (
      <AppScreen style={styles.centered}>
        <ActivityIndicator size="large" color={appColors.primary} />
        <Text style={styles.helperText}>Loading products and customers</Text>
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
              <Text style={styles.title}>{step === 3 ? 'Review sale' : repeatSaleId ? 'Repeat sale' : 'New sale'}</Text>
              {step === 3 ? <Text style={styles.subtitle}>{`DRAFT · ${(saleDay ? new Date(`${saleDay}T12:00:00`) : new Date()).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase()}`}</Text> : null}
            </View>
            {hasChanges ? <Pressable accessibilityRole="button" accessibilityLabel="Discard sale" disabled={saving} onPress={() => { if (!submitting.current) setLeaveConfirm(true); }} style={styles.discardButton}><Text style={styles.discardText}>Discard</Text></Pressable> : <View style={styles.discardButton} />}
          </View>
          <View accessibilityRole="tablist" style={styles.steps}>
            {(['Items & quantities', 'Review'] as const).map((label, index) => {
              const value = (index === 0 ? 1 : 3) as 1 | 3;
              const completed = step > value;
              const active = step === value;
              return (
                <Pressable key={label} accessibilityRole="tab" accessibilityLabel={`Step ${index + 1} of 2: ${label}${completed ? ', done' : ''}`} accessibilityState={{ selected: active, disabled: value >= step && !active }} onPress={() => { if (value < step) setStep(value); }} style={styles.step}>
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
        <KeyboardAvoidingView style={styles.fill} behavior="padding">
        <ScrollView pointerEvents={saving ? 'none' : 'auto'} style={styles.fill} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          {draftStorageError ? <Text accessibilityRole="alert" style={styles.error}>{draftStorageError}</Text> : null}
          {draftCandidate ? <View style={styles.reviewCard}><Text style={styles.sectionTitle}>Continue your saved draft?</Text><Text style={styles.productMeta}>{draftCandidate.contactName || 'No contact selected'} · {Object.keys(draftCandidate.quantities).length} items · {formatDateTime(draftCandidate.updatedAt)}</Text><View style={{ flexDirection: 'row', gap: 18, marginTop: 12 }}><Pressable accessibilityRole="button" onPress={restoreDraft} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={styles.changeText}>Restore draft</Text></Pressable><Pressable accessibilityRole="button" onPress={() => void discardStoredDraft()} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={styles.changeText}>Discard saved draft</Text></Pressable></View></View> : null}
          <TransactionSaveNotice kind="sale" saving={saving} outcome={saveOutcome} error={error} onEdit={() => setStep(1)} onActivity={() => router.push('/(tabs)/activity')} />
          {selectedCustomer && !showCustomerPicker ? (
            <View style={styles.selectedCustomer}>
              <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.customerGlyph}>♙</Text>
              <Text numberOfLines={1} style={styles.selectedCustomerName}>Customer · {selectedCustomer.name}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`Change customer, now ${selectedCustomer.name}`} hitSlop={8} onPress={() => { setCustomerSearch(''); setShowAllCustomers(false); setShowCustomerPicker(true); }} style={styles.changeLink}><Text style={styles.changeText}>Change</Text></Pressable>
            </View>
          ) : (
            <View style={styles.customerSection}>
              <Text style={styles.sectionTitle}>Choose customer</Text>
              <TextInput accessibilityLabel="Search customers by name or phone" value={customerSearch} onChangeText={(value) => { setCustomerSearch(value); setShowAllCustomers(false); }} editable={!addingCustomer} placeholder="Search customer name or phone" placeholderTextColor="#7A817E" style={styles.input} />
              <Pressable accessibilityRole="button" onPress={() => { setCustomerSearch(''); setShowAllCustomers((current) => !current); }} style={styles.textButton}><Text style={styles.textButtonLabel}>{showAllCustomers ? 'Hide customers' : 'Show all customers'}</Text></Pressable>
              {customerSearch.trim() || showAllCustomers ? (
                <View style={styles.customerDropdown}>
                  <ScrollView style={styles.customerResults} nestedScrollEnabled keyboardShouldPersistTaps="handled">
                    {shownCustomers.shown.map((customer) => {
                      const selected = customer.id === customerId;
                      return (
                        <Pressable accessibilityRole="button" key={customer.id} onPress={() => { setCustomerId(customer.id); setCustomerSearch(''); setShowAllCustomers(false); setShowCustomerPicker(false); }} style={[styles.customerOption, selected && styles.customerOptionSelected]}>
                          <View style={styles.personGlyph}>{customer.imageThumbnail ? <ProductThumbnail uri={customer.imageThumbnail} /> : <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.personGlyphText}>♙</Text>}</View>
                          <View style={styles.customerOptionCopy}>
                            <Text style={styles.customerOptionName}>{customer.name}</Text>
                            <Text style={styles.customerOptionMeta}>{customer.phone || customer.contactName || 'Customer'}</Text>
                          </View>
                          {selected ? <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.selectedMark}>✓</Text> : null}
                        </Pressable>
                      );
                    })}
                    {shownCustomers.hidden ? <Text style={styles.customerEmpty}>{moreResultsHint(shownCustomers.hidden)}</Text> : null}
                    {!filteredCustomers.length ? (
                      <>
                        <Text style={styles.customerEmpty}>{customerSearch.trim() ? 'No customer found.' : 'No customers yet. Search a name to add a customer.'}</Text>
                        {customerSearch.trim() ? <Pressable accessibilityRole="button" accessibilityState={{ disabled: addingCustomer }} disabled={addingCustomer} onPress={() => void addCustomer()} style={[styles.customerOption, addingCustomer && styles.disabled]}>
                          <View style={styles.personGlyph}><Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.personGlyphText}>+</Text></View>
                          <Text style={styles.customerOptionName}>{addingCustomer ? 'Adding…' : `Add customer “${customerSearch.trim()}”`}</Text>
                        </Pressable> : null}
                      </>
                    ) : null}
                  </ScrollView>
                </View>
              ) : null}
            </View>
          )}

          {step === 1 ? (
            <>
              <View style={styles.searchWrap}>
                <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.searchIcon}>⌕</Text>
                <TextInput accessibilityLabel="Search products" value={productSearch} onChangeText={(value) => { setProductSearch(value); setShowAllProducts(false); clearErrorOnEdit(); }} placeholder="Name, SKU, barcode or material" placeholderTextColor="#7A817E" style={styles.search} autoCapitalize="none" />
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryList}>
                {categories.map((value) => (
                  <Pressable key={value} accessibilityRole="button" accessibilityLabel={`Category ${value}`} accessibilityState={{ selected: category === value }} onPress={() => setCategory(value)} style={[styles.categoryChip, category === value && styles.categorySelected]}>
                    <Text style={[styles.categoryText, category === value && styles.categoryTextSelected]}>{value}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              <View style={styles.searchOptions}>
                <Pressable accessibilityRole="switch" accessibilityLabel="Search only products in stock" accessibilityState={{ checked: stockOnly }} onPress={() => setStockOnly((current) => !current)} style={[styles.stockOnly, stockOnly && styles.stockOnlyActive]}>
                  <Text style={[styles.stockOnlyText, stockOnly && styles.stockOnlyTextActive]}>{stockOnly ? '✓ Search: in stock only' : 'Search: all products'}</Text>
                </Pressable>
              </View>
              <Pressable accessibilityRole="button" onPress={() => { setProductSearch(''); setShowAllProducts((current) => !current); }} style={styles.textButton}><Text style={styles.textButtonLabel}>{showAllProducts ? 'Hide products' : category === 'All' ? 'Show all products' : `Show all products in ${category}`}</Text></Pressable>
              {productSearch.trim() || showAllProducts ? <View style={styles.suggestionDropdown}>
                <ScrollView style={{ maxHeight: 260 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
                  {shownProducts.shown.map((product) => {
                    const added = Object.prototype.hasOwnProperty.call(quantities, product.id);
                    return <Pressable key={product.id} accessibilityRole="button" accessibilityLabel={`Select ${product.name}`} onPress={() => { if (!added) toggleProduct(product); else setQuantities((current) => { const next = { ...current }; const quantity = next[product.id]; delete next[product.id]; return { ...next, [product.id]: quantity }; }); setProductSearch(''); }} style={styles.suggestionRow}>
                      <ProductThumbnail uri={product.imageThumbnail} />
                      <View style={{ flex: 1 }}><Text style={styles.productName}>{product.name}</Text><Text style={styles.productMeta}>{product.sku} · {formatQuantity(stock[product.id] ?? 0, product.unit)} available</Text></View>
                      <Text style={styles.changeText}>{added ? 'Added ✓' : formatMoney(Number(product.sellingPrice))}</Text>
                    </Pressable>;
                  })}
                  {shownProducts.hidden ? <Text style={[styles.helperText, { padding: 14 }]}>{moreResultsHint(shownProducts.hidden)}</Text> : null}
                  {!filteredProducts.length ? <Text style={[styles.helperText, { padding: 14 }]}>No matching products. Try another search or category.</Text> : null}
                  {!filteredProducts.length && can('products.create') ? createProductLink() : null}
                </ScrollView>
              </View> : null}
              <View style={styles.sectionHeading}>
                <Text style={styles.sectionTitle}>{`Sale items · ${saleItems.length}`}</Text>
              </View>
              {saleItems.map(({ product }) => {
                const selected = Object.prototype.hasOwnProperty.call(quantities, product.id);
                const quantity = Number(quantities[product.id]) || 0;
                const option = product.sellingOptions?.find((entry) => entry.id === selectedOptions[product.id]);
                const unit = option?.unit ?? sellingUnits[product.id] ?? product.unit;
                const price = Number(option?.sellingPrice ?? prices[product.id] ?? product.sellingPrice);
                const invalidMessage = selected ? lineError({ product, quantity, price, option }) : null;
                const short = Boolean(invalidMessage) && overStock({ product, quantity, option, unit });
                return (
                  <View key={product.id} style={[styles.quantityCard, invalidMessage && styles.quantityCardInvalid]}>
                    <View style={styles.productHeader}>
                      <ProductThumbnail uri={product.imageThumbnail} />
                      <View style={styles.productCopy}>
                        <Text style={styles.productName}>{product.name}</Text>
                        <Text style={styles.productMeta}>{product.sku} · {formatQuantity(stock[product.id] ?? 0, product.unit)} available</Text>
                      </View>
                      <Pressable accessibilityRole="button" accessibilityLabel={`${selected ? "Remove" : "Add"} ${product.name}`} onPress={() => toggleProduct(product)} style={{ minHeight: 44, justifyContent: "center" }}><Text style={styles.changeText}>{selected ? "Remove" : "Add"}</Text></Pressable>
                    </View>
                    {product.sellingOptions?.length ? <>
                      <Text style={[styles.fieldLabel, { marginTop: 16 }]}>Choose a selling option</Text>
                      <View style={styles.sellingOptionList}>
                        {product.sellingOptions.map((entry) => {
                          const selected = option?.id === entry.id;
                          return <Pressable key={entry.id} accessibilityRole="button" accessibilityLabel={`${entry.name}, ${formatQuantity(entry.quantity, entry.unit)}, ${formatMoney(Number(entry.sellingPrice))}`} accessibilityState={{ selected }} onPress={() => { setSelectedOptions((current) => ({ ...current, [product.id]: entry.id })); changeQuantity(product.id, '1'); }} style={[styles.sellingOptionCard, selected && styles.sellingOptionSelected]}>
                            <View style={[styles.optionRadio, selected && styles.optionRadioSelected]}>{selected ? <View style={styles.optionRadioDot} /> : null}</View>
                            <View style={{ flex: 1 }}><Text style={styles.sellingOptionName}>{entry.name}</Text><Text style={styles.sellingOptionQuantity}>{formatQuantity(entry.quantity, entry.unit)} included</Text></View>
                            <Text style={styles.sellingOptionPrice}>{formatMoney(Number(entry.sellingPrice))}</Text>
                          </Pressable>;
                        })}
                        <Pressable accessibilityRole="button" accessibilityState={{ selected: !option }} onPress={() => { setSelectedOptions((current) => ({ ...current, [product.id]: '' })); changeQuantity(product.id, '1'); }} style={[styles.sellingOptionCard, !option && styles.sellingOptionSelected]}>
                          <View style={[styles.optionRadio, !option && styles.optionRadioSelected]}>{!option ? <View style={styles.optionRadioDot} /> : null}</View>
                          <View style={{ flex: 1 }}><Text style={styles.sellingOptionName}>Standard sale</Text><Text style={styles.sellingOptionQuantity}>Use the regular unit and price</Text></View>
                        </Pressable>
                      </View>
                    </> : null}
                    {!option ? <>
                    <Text style={[styles.fieldLabel, { marginTop: 12 }]}>Selling unit</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginVertical: 10 }}>
                      {(product.piecesPerUnit || ['BOX', 'PACK', 'DOZEN'].includes(product.unit) ? [product.unit, 'PIECE'] : [product.unit]).map((choice) => {
                        const unavailable = choice === 'PIECE' && product.unit !== 'PIECE' && !product.piecesPerUnit;
                        const selected = unit === choice;
                        return <Pressable key={choice} accessibilityLabel={`Sell ${product.name} by ${formatUnitLabel(choice)}`} accessibilityRole="button" accessibilityState={{ selected, disabled: unavailable }} disabled={unavailable} onPress={() => changeSellingUnit(product, choice)} style={{ borderWidth: 1, borderColor: selected ? '#176B50' : '#D5DAD7', borderRadius: 10, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: selected ? '#176B50' : '#F4F4F4', opacity: unavailable ? 0.45 : 1 }}><Text style={{ color: selected ? '#FFFFFF' : '#24332A', fontWeight: '600' }}>{formatUnitLabel(choice)}{selected ? ' ✓' : ''}</Text></Pressable>;
                      })}
                    </View>
                    {product.piecesPerUnit ? <Text style={styles.helperText}>1 {formatUnitLabel(product.unit)} = {product.piecesPerUnit} pieces. Changing the selling unit resets quantity to 1; check the suggested rate.</Text> : ['BOX', 'PACK', 'DOZEN'].includes(product.unit) ? <Text style={styles.helperText}>Piece sales are unavailable because pieces per group is not configured. Set the group size on the product before recording opening stock.</Text> : null}
                    </> : <Text style={styles.helperText}>Each {option.name} contains {option.quantity} {formatUnitLabel(option.unit)}.</Text>}
                    <View style={styles.inputRow}>
                      <View style={styles.quantityField}>
                        <Text style={styles.fieldLabel}>{option ? `Number of ${option.name}` : `Quantity · ${formatUnitLabel(unit)}`}</Text>
                        <View style={styles.quantityControl}>
                          <Pressable accessibilityRole="button" accessibilityLabel={`Decrease ${product.name} quantity`} onPress={() => changeQuantity(product.id, String(Math.max(0, quantity - (option || unit === 'PIECE' ? 1 : 0.5))))} style={styles.stepButton}><Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.stepText}>−</Text></Pressable>
                          <TextInput accessibilityLabel={`${product.name} quantity`} placeholder="0" value={quantities[product.id] ?? ''} onChangeText={(value) => changeQuantity(product.id, value)} keyboardType="decimal-pad" style={styles.quantityInput} />
                          <Pressable accessibilityRole="button" accessibilityLabel={`Increase ${product.name} quantity`} onPress={() => changeQuantity(product.id, String(quantity + (option || unit === 'PIECE' ? 1 : 0.5)))} style={styles.stepButton}><Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.stepText}>+</Text></Pressable>
                        </View>
                      </View>
                      <View style={styles.priceField}>
                        <Text style={styles.fieldLabel}>{option ? 'Price per option' : `Sell rate / ${formatUnitLabel(unit)}`}</Text>
                        <TextInput accessibilityLabel={`${product.name} selling price`} editable={!option} value={option?.sellingPrice ?? prices[product.id] ?? String(product.sellingPrice)} onChangeText={(value) => changePrice(product.id, value)} placeholder="0.00" keyboardType="decimal-pad" style={styles.priceInput} />
                      </View>
                    </View>
                    {isFinishStock(product) ? <SectionFields finishId={product.finishId!} finishName={product.name.replace(/^Aluminium /, '')} products={everyProduct} rows={sections[product.id] ?? []} stock={stock} onChange={(rows) => changeSections(product.id, rows)} /> : null}
                    {invalidMessage ? <Text accessibilityLiveRegion="polite" style={styles.invalidText}>{invalidMessage}</Text> : null}
                    {short ? stockFixLink(product.id, product.name) : null}
                    {repeatPriceNotes[product.id] ? <Text style={styles.helperText}>{repeatPriceNotes[product.id]}</Text> : null}
                    {product.unit === 'SQUARE_FOOT' ? (
                      <Pressable onPress={() => router.push(`/calculator/glass?productId=${encodeURIComponent(product.id)}&for=sale`)} style={styles.measureLink}>
                        <Text style={styles.measureText}>Calculate from glass dimensions ›</Text>
                      </Pressable>
                    ) : null}
                    <View style={styles.lineTotal}>
                      <Text style={styles.lineTotalLabel}>Line total</Text>
                      <Text style={styles.lineTotalValue}>{formatMoney(quantity * price)}</Text>
                    </View>
                  </View>
                );
              })}
              {!saleItems.length ? <Text style={styles.empty}>{products.length ? 'Search above and select a product to start this sale.' : 'No products yet.'}</Text> : null}
              {!saleItems.length && !products.length && can('products.create') ? createProductLink() : null}
            </>
          ) : null}

          {step === 3 ? (
            <>
              <Pressable onPress={() => { setStep(1); setCustomerSearch(''); setShowAllCustomers(false); setShowCustomerPicker(true); }} style={styles.reviewCustomer}>
                <View style={styles.personGlyph}>{selectedCustomer?.imageThumbnail ? <ProductThumbnail uri={selectedCustomer?.imageThumbnail} /> : <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.personGlyphText}>♙</Text>}</View>
                <View style={styles.customerOptionCopy}>
                  <Text style={styles.customerOptionMeta}>Customer</Text>
                  <Text style={styles.customerOptionName}>{selectedCustomer?.name ?? 'Select customer'}</Text>
                  <Text style={styles.customerOptionMeta}>{selectedCustomer?.phone ?? selectedCustomer?.contactName ?? ''}</Text>
                </View>
                <Text aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" style={styles.chevron}>›</Text>
              </Pressable>
              <View style={styles.reviewHeading}><Text style={styles.sectionTitle}>Items · {saleItems.length}</Text><Pressable onPress={() => setStep(1)}><Text style={styles.changeText}>+ Add item</Text></Pressable></View>
              {saleItems.map(({ product, quantity, price, unit, option }) => { const problem = lineError({ product, quantity, price, option }); return (
                <View key={product.id} style={[styles.reviewCard, problem ? styles.quantityCardInvalid : null]}>
                  <Text style={styles.reviewProductName}>{product.name}</Text>
                  <Text style={styles.productMeta}>{product.sku}</Text>
                  <View style={styles.reviewLine}>
                    <Text style={styles.reviewQuantity}>{option ? `${quantity} ${option.name}` : formatQuantity(quantity, unit)} × {formatMoney(price)} / {formatUnitLabel(unit)}</Text>
                    <Text style={styles.reviewTotal}>{formatMoney(quantity * price)}</Text>
                  </View>
                  <SectionLines sections={typedSections(sections[product.id], everyProduct)} />
                  <Text style={styles.projectedStock}>
                    Projected stock after saving: {formatQuantity(Math.max(0, (stock[product.id] ?? 0) - stockUsed(product, quantity, option, unit)), product.unit)}
                    {product.unit === 'PIECE' ? ' · Whole units confirmed' : ''}
                  </Text>
                  {problem ? <Text accessibilityRole="alert" style={styles.invalidText}>{problem}</Text> : null}
                  {problem && overStock({ product, quantity, option, unit }) ? stockFixLink(product.id, product.name) : null}
                  {problem ? <Pressable accessibilityRole="button" onPress={() => setStep(1)} style={styles.measureLink}><Text style={styles.measureText}>Fix on Items ›</Text></Pressable> : null}
                </View>
              ); })}
              <View style={styles.reviewCard}>
                <Text style={styles.sectionTitle}>Sale date</Text>
                <Text style={styles.helperText}>Leave as today unless you are entering an older bill.</Text>
                <DatePicker value={saleDay || dateKey(new Date())} onChange={(value) => setSaleDay(value === dateKey(new Date()) ? '' : value)} maximumDate={dateKey(new Date())} title="Select sale date" clearLabel="Use today" style={{ marginTop: 10 }} />
              </View>
              <SaleReferencePhoto value={referenceImage} onBusy={setPhotoBusy} onChange={(value) => { setReferenceImage(value); clearErrorOnEdit(); }} disabled={saving} />
               <TransactionFinanceFields kind="sale" subtotal={subtotal} tax={taxTotal} total={total} chargeGst={chargeGst} gstSwitch={<ChargeGstSwitch kind="sale" value={chargeGst} onChange={setChargeGstOn} shop={shop} disabled={saving} />} discount={{ mode: discountMode, value: discountValue, amount: discountTotal, error: discountProblem, onMode: (value) => { setDiscountMode(value); setDiscountValue(''); }, onValue: setDiscountValue }} mode={paymentMode} onMode={setPaymentMode} paid={paidInput} onPaid={setPaidInput} dueDate={dueDate} onDueDate={setDueDate} method={paymentMethod} onMethod={(value) => setPaymentMethod(value as PaymentMethod)} />
              {walkInCredit ? <FormError message={WALK_IN_PAYMENT_MESSAGE} /> : null}
            </>
          ) : null}
        </ScrollView>

        <View style={styles.footer}>
          <FormError message={saving ? '' : error} />
          {step !== 3 ? (
            <Pressable onPress={continueToReview} style={styles.submitButton}>
              <Text style={styles.submitText}>Review sale · {saleItems.length} items · {formatMoney(total)}</Text>
            </Pressable>
          ) : (
            <>
            {saveBlock ? <Text accessibilityRole="alert" style={[styles.invalidText, { marginTop: 0, marginBottom: 8 }]}>{saveBlock}</Text> : null}
            <Pressable disabled={Boolean(saveBlock) || !quantitiesValid || saving || photoBusy || !paymentValid || Boolean(draftCandidate)} onPress={() => void saveSale()} style={[styles.submitButton, (Boolean(saveBlock) || !quantitiesValid || saving || photoBusy || !paymentValid || Boolean(draftCandidate)) && styles.disabled]}>
              <Text style={styles.submitText}>{transactionSaveLabel({ busy: photoBusy ? 'Preparing photo…' : undefined, saving, outcome: saveOutcome, savingLabel: 'Saving sale…', saveLabel: `Save sale · ${formatMoney(total)}` })}</Text>
            </Pressable>
            </>
          )}
        </View>
        </KeyboardAvoidingView>

        <Modal statusBarTranslucent visible={receiptVisible} animationType="slide" onRequestClose={() => { setReceiptVisible(false); router.back(); }}>
          {receiptData ? <TransactionReceipt inModal data={receiptData} onBack={() => { setReceiptVisible(false); router.back(); }} onView={() => { setReceiptVisible(false); router.replace(`/sale/${receiptData.id}`); }} onNew={() => { discardDraftWrites.current = false; setReceiptVisible(false); router.replace(`/sale/create`); setQuantities({}); setSections({}); setReferenceImage(undefined); setStep(1); setReceiptData(null); setSaveOutcome(null); setSaveRequestId(requestKey()); setPaymentMode('full'); setPaidInput(''); setDueDate(''); setDiscountMode('amount'); setDiscountValue(''); setChargeGstOn(false); setSelectedOptions({}); setSellingUnits({}); setUnitPrices({}); setPrices({}); setRepeatPriceNotes({}); setSaleDay(''); setPaymentMethod('CASH'); setShowAllProducts(false); setProductSearch(''); setCustomerId(''); setCustomerSearch(''); setShowAllCustomers(false); setShowCustomerPicker(true); if (savedBalancesForNext.current) setStock(savedBalancesForNext.current); }} /> : null}
        </Modal>
        <ConfirmationDialog
          visible={leaveConfirm}
          {...discardBillDialog('sale', { contactName: selectedCustomer?.name, itemCount: saleItems.length, hasFile: Boolean(referenceImage) })}
          onCancel={() => setLeaveConfirm(false)}
          onConfirm={() => { stopDraftWrites(); if (appSession.current) void clearDraft(appSession.current, 'sale'); setLeaveConfirm(false); router.back(); }}
        />
      </View>
    </AppScreen>
  );
}


const styles = StyleSheet.create({
  sellingOptionList: { gap: 8, marginTop: 8, marginBottom: 14 },
  sellingOptionCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 70, borderWidth: 1, borderColor: '#E1E7E3', borderRadius: 12, backgroundColor: '#FAFCFB' },
  sellingOptionSelected: { borderColor: '#176B50', backgroundColor: '#EDF6F0' },
  sellingOptionName: { color: '#24332A', fontSize: 14, fontWeight: '700' },
  sellingOptionQuantity: { color: '#737B77', fontSize: 12, marginTop: 4 },
  sellingOptionPrice: { color: '#176B50', fontSize: 16, fontWeight: '700', flexShrink: 1 },
  optionRadio: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: '#BAC8C0', alignItems: 'center', justifyContent: 'center' },
  optionRadioSelected: { borderColor: '#176B50' },
  optionRadioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#176B50' },

  centered: { justifyContent: 'center', alignItems: 'center', gap: 12 },
  fill: { flex: 1 },
  changeLink: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  searchOptions: { flexDirection: 'row', justifyContent: 'flex-start', marginBottom: 2 },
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
  selectedCustomer: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 9, backgroundColor: '#FFFFFF', borderRadius: 13, paddingHorizontal: 13, marginBottom: 14 },
  customerGlyph: { color: '#176B50', fontSize: 20 },
  selectedCustomerName: { color: '#24332A', fontSize: 12, fontWeight: '600', flex: 1 },
  changeText: { color: '#176B50', fontSize: 12, fontWeight: '800' },
  customerSection: { padding: 14, backgroundColor: '#FFFFFF', borderRadius: 14, marginBottom: 14, borderWidth: 1, borderColor: '#E1E1E1' },
  sectionTitle: { color: '#24332A', fontSize: 16, fontWeight: '800' },
  input: { minHeight: 47, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 11, paddingHorizontal: 12, color: '#24332A', fontSize: 13, marginTop: 10 },
  customerOption: { minHeight: 57, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: 1, borderBottomColor: '#EEEEEE', paddingVertical: 8 },
  customerOptionSelected: { backgroundColor: '#F2F8F5' },
  personGlyph: { width: 36, height: 36, borderRadius: 11, backgroundColor: '#E7F2ED', alignItems: 'center', justifyContent: 'center' },
  personGlyphText: { color: '#176B50', fontSize: 18 },
  customerOptionCopy: { flex: 1 },
  customerOptionName: { color: '#24332A', fontSize: 13, fontWeight: '700' },
  customerOptionMeta: { color: '#737B77', fontSize: 10, marginTop: 3 },
  selectedMark: { color: '#176B50', fontSize: 17, fontWeight: '800', paddingHorizontal: 8 },
  textButton: { paddingVertical: 10, alignItems: 'center' },
  textButtonLabel: { color: '#176B50', fontSize: 11, fontWeight: '700' },
  customerDropdown: { borderWidth: 1, borderColor: '#D5DAD7', borderRadius: 11, marginTop: 6, paddingHorizontal: 10, overflow: 'hidden' },
  customerResults: { maxHeight: 285 },
  customerEmpty: { color: '#737B77', fontSize: 12, paddingVertical: 12 },
  smallButton: { minWidth: 59, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: '#176B50', paddingHorizontal: 12 },
  smallButtonText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  suggestionDropdown: { backgroundColor: '#FFFFFF', borderColor: '#D5DAD7', borderWidth: 1, borderRadius: 13, marginTop: -9, marginBottom: 13, overflow: 'hidden' },
  suggestionRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 60, borderBottomWidth: 1, borderBottomColor: '#EAEDEB' },
  searchWrap: { minHeight: 52, flexDirection: 'row', alignItems: 'center', backgroundColor: '#FFFFFF', borderColor: '#E1E1E1', borderWidth: 1, borderRadius: 13, paddingHorizontal: 13, marginBottom: 13 },
  searchIcon: { color: '#737B77', fontSize: 25, marginRight: 8 },
  search: { flex: 1, color: '#24332A', fontSize: 14, paddingVertical: 11 },
  categoryList: { gap: 8, paddingBottom: 12 },
  categoryChip: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 13, backgroundColor: '#FFFFFF', borderRadius: 11, borderWidth: 1, borderColor: '#E1E1E1' },
  categorySelected: { backgroundColor: '#176B50', borderColor: '#176B50' },
  categoryText: { color: '#737B77', fontSize: 12, fontWeight: '600' },
  categoryTextSelected: { color: '#FFFFFF', fontWeight: '700' },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 3, marginBottom: 10 },
  stockOnly: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 12, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1' },
  stockOnlyActive: { backgroundColor: '#E7F2ED', borderColor: '#E7F2ED' },
  stockOnlyText: { color: '#737B77', fontSize: 10, fontWeight: '700' },
  stockOnlyTextActive: { color: '#176B50' },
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
  priceFact: { flex: 1, alignItems: 'flex-start' },
  stockValue: { color: '#176B50', fontSize: 12, fontWeight: '800' },
  factLabel: { color: '#737B77', fontSize: 10, marginTop: 4 },
  priceValue: { color: '#24332A', fontSize: 12, fontWeight: '700', marginTop: 4 },
  sellValue: { color: '#176B50', fontSize: 12, fontWeight: '800', marginTop: 4 },
  addedText: { color: '#176B50', fontSize: 11, fontWeight: '700', marginTop: 11 },
  quantityCard: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 15, padding: 14, marginBottom: 11 },
  quantityCardInvalid: { borderColor: '#D9877B', backgroundColor: '#FFFCFB' },
  productHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  removeText: { color: '#A74737', fontSize: 25, paddingHorizontal: 5 },
  inputRow: { flexDirection: 'row', gap: 11, marginTop: 14 },
  quantityField: { flex: 1.1, minWidth: 0 },
  priceField: { flex: 1, minWidth: 0 },
  fieldLabel: { color: '#737B77', fontSize: 10, fontWeight: '700', marginBottom: 6 },
  quantityControl: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 10, overflow: 'hidden' },
  stepButton: { width: 35, height: 43, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F3F3F3' },
  stepText: { color: '#176B50', fontSize: 19, fontWeight: '700' },
  quantityInput: { flex: 1, minWidth: 0, height: 43, textAlign: 'center', color: '#24332A', fontSize: 14, paddingHorizontal: 3 },
  priceInput: { minHeight: 43, borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 10, paddingHorizontal: 10, color: '#24332A', fontSize: 13 },
  invalidText: { color: '#A74737', fontSize: 11, marginTop: 9 },
  measureLink: { marginTop: 9, alignSelf: 'flex-start' },
  measureText: { color: '#176B50', fontSize: 11, fontWeight: '700' },
  lineTotal: { flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: '#E9E9E9', marginTop: 12, paddingTop: 10 },
  lineTotalLabel: { color: '#737B77', fontSize: 11 },
  lineTotalValue: { color: '#24332A', fontSize: 13, fontWeight: '800' },
  empty: { color: '#737B77', backgroundColor: '#FFFFFF', borderRadius: 13, textAlign: 'center', padding: 17, fontSize: 12 },
  reviewCustomer: { minHeight: 84, flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: '#FFFFFF', borderRadius: 15, borderWidth: 1, borderColor: '#E1E1E1', padding: 13 },
  chevron: { color: '#737B77', fontSize: 24 },
  reviewHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 18, marginBottom: 10 },
  reviewCard: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 15, padding: 14, marginBottom: 10 },
  reviewProductName: { color: '#24332A', fontSize: 15, fontWeight: '800' },
  reviewLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 11 },
  reviewQuantity: { color: '#737B77', fontSize: 11, flex: 1 },
  reviewTotal: { color: '#24332A', fontSize: 15, fontWeight: '800' },
  projectedStock: { color: '#176B50', fontSize: 10, marginTop: 10 },
  paymentCard: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 15, padding: 14, marginTop: 4 },
  paymentList: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 11 },
  paymentOption: { minWidth: 66, alignItems: 'center', borderWidth: 1, borderColor: '#E1E1E1', borderRadius: 10, paddingHorizontal: 11, paddingVertical: 9 },
  paymentOptionSelected: { backgroundColor: '#E7F2ED', borderColor: '#176B50' },
  paymentText: { color: '#737B77', fontSize: 11 },
  paymentTextSelected: { color: '#176B50', fontWeight: '800' },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: 1, borderTopColor: '#E1E1E1', marginTop: 16, paddingTop: 14 },
  totalLabel: { color: '#24332A', fontSize: 15, fontWeight: '700' },
  totalValue: { color: '#176B50', fontSize: 22, fontWeight: '800' },
  footer: { paddingHorizontal: 17, paddingTop: 10, paddingBottom: 13, backgroundColor: '#FFFFFF', borderTopWidth: 1, borderTopColor: '#E1E1E1' },
  submitButton: { minHeight: 48, paddingHorizontal: 12, paddingVertical: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: '#176B50', borderRadius: 12 },
  submitText: { textAlign: 'center', flexShrink: 1, color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  disabled: { opacity: 0.5 },
  receiptBackdrop: { flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(20, 31, 25, 0.4)' },
  receiptCard: { maxHeight: '85%', padding: 20, backgroundColor: '#FFFFFF', borderRadius: 19 },
  receiptIcon: { alignSelf: 'center', width: 54, height: 54, borderRadius: 27, backgroundColor: '#E7F2ED', alignItems: 'center', justifyContent: 'center' },
  receiptCheck: { color: '#176B50', fontSize: 27, fontWeight: '800' },
  receiptTitle: { color: '#24332A', fontSize: 22, fontWeight: '800', textAlign: 'center', marginTop: 11 },
  receiptSubtitle: { color: '#737B77', fontSize: 12, textAlign: 'center', marginTop: 4, marginBottom: 14 },
  receiptBody: { maxHeight: 250, borderTopWidth: 1, borderTopColor: '#E1E1E1', borderBottomWidth: 1, borderBottomColor: '#E1E1E1', paddingVertical: 12, marginBottom: 14 },
  receiptText: { color: '#24332A', fontSize: 12, lineHeight: 22 },
});
