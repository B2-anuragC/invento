import type { ScrollViewInstance } from 'react-native';
import { readProductFavorites } from '@/services/product-favorites';
import { BackButton } from '@/components/back-button';
import { ProductThumbnail } from '@/components/product-photo';
import {
  readDraft,
  saveDraft,
  clearDraft,
  type TransactionDraft,
} from "@/services/transaction-drafts";
import { Ionicons } from '@/components/ui/icon';
import { discountError, sellingUnitConversion, WALK_IN_PAYMENT_MESSAGE, type LearnedAlias } from "@invento/shared";
import { aliasesStillOnBill } from "@/services/bill-scan";
import { BarcodeScanner } from "@/components/barcode-scanner";
import { SaleReferencePhoto } from "@/components/sale-reference-photo";
import { receiveScannedBill, type ScannedBill } from "@/services/scan-handoff";
import { productForCode } from "@/services/camera-access";
import { useFocusEffect, useRouter } from "expo-router";
import { useNavigation, usePreventRemove } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePermissions } from "@/services/permissions";
import { stockShortfallFix } from "@/services/form-blockers";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ActionButton,
  AppScreen,
  ConfirmationDialog,
  formatUnitLabel,
} from "@/components/invento-ui";
import { TransactionFinanceFields, type DiscountMode } from "@/components/transaction-finance-fields";
import { TransactionSaveNotice } from "@/components/transaction-save-notice";
import { isFinishStock } from "@invento/shared";
import { SectionFields } from "@/components/section-fields";
import { billableProducts, lineSectionsError, sectionsInput, type SectionDraft } from "@/services/aluminium";
import { FormError } from "@/components/form-error";
import { DatePicker } from "@/components/date-picker";
import { dateKey, dayToTimestamp } from "@/services/date-limits";
import { capResults, matchesContactSearch, moreResultsHint } from "@/services/search-helpers";
import { matchingProducts, restoreQuickLines, suggestedProducts } from "@/services/quick-sale";
import { paymentMethodLabel } from "@/services/payment-methods";
import {
  decodeDraftLines,
  encodeDraftLines,
  sameLine,
  savedLineKey,
} from "@/services/bill-lines";
import { formatMoney as money, formatQuantity } from '@/services/format';
import { chargeGstSwitch, saleGstDetails } from '@/services/gst';
import { ChargeGstSwitch } from '@/components/charge-gst-switch';
import {
  TransactionReceipt,
  type ReceiptData,
} from "@/components/transaction-receipt";
import {
  ApiError,
  appSession,
  createCustomer,
  createSale,
  fetchCustomers,
  fetchInventory,
  fetchProducts,
  fetchReceiptShop,
  fetchSales,
  type BusinessDetails,
  type CreateSaleInput,
  type CustomerRecord,
  type ProductRecord,
} from "@/services/api";
import {
  requestKey,
  saleDiscountInput,
  transactionTotals,
  validDueDate,
} from "@/services/transaction-accounting";

type Line = {
  productId: string;
  optionId?: string;
  quantity: string;
  price: string;
  /** Sections named under an aluminium finish. */
  sections?: SectionDraft[];
};

export default function QuickBillScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { can } = usePermissions();
  const [everyProduct, setProducts] = useState<ProductRecord[]>([]);
  // Sections are named under their finish, so the lists offer only what is billed.
  const products = useMemo(() => billableProducts(everyProduct), [everyProduct]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [stock, setStock] = useState<Record<string, number>>({});
  const [lines, setLines] = useState<Line[]>([]);
  const [favorites, setFavorites] = useState<Record<string, boolean>>({});
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const [productGroup, setProductGroup] = useState<'recent' | 'favorites'>('recent');
  const [removedLine, setRemovedLine] = useState<{ line: Line; index: number } | null>(null);
  const [search, setSearch] = useState("");
  // Filtering thousands of products on every keystroke is slow on low-end phones.
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 200);
    return () => clearTimeout(timer);
  }, [search]);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const billScroll = useRef<ScrollViewInstance>(null);
  const scrollToReview = useRef(false);
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [panel, setPanel] = useState<"customer" | "payment" | "scanner" | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [draftReady, setDraftReady] = useState(false);
  const [draftMessage, setDraftMessage] = useState("");
  const savedOnDevice = useRef(false);
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [addingCustomer, setAddingCustomer] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"full" | "partial" | "credit">("full");
  const [discountMode, setDiscountMode] = useState<DiscountMode>("amount");
  const [discountValue, setDiscountValue] = useState("");
  // A backdated bill day (YYYY-MM-DD); empty means today, so a screen left
  // open past midnight does not silently backdate the sale.
  const [saleDay, setSaleDay] = useState("");
  const [chargeGstOn, setChargeGstOn] = useState(false);
  const [shop, setShop] = useState<BusinessDetails | null>(null);
  const [paid, setPaid] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [method, setMethod] =
    useState<CreateSaleInput["paymentMethod"]>("CASH");
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  // The bill photo, set when this sale came from a scanned handwritten bill.
  const [referenceImage, setReferenceImage] = useState<string | undefined>();
  // An unfinished sale opened again: say so, so its lines are not mistaken for a fresh bill.
  const [resumedDraft, setResumedDraft] = useState(false);
  // Names confirmed on the scanned bill, remembered for the next scan once this sale is saved.
  const [learnedAliases, setLearnedAliases] = useState<LearnedAlias[]>([]);
  const [pendingScan, setPendingScan] = useState<ScannedBill | null>(null);
  const [outcome, setOutcome] = useState<"rejected" | "unknown" | null>(null);
  const [confirmEdit, setConfirmEdit] = useState(false);
  const [leaveAction, setLeaveAction] = useState<
    Parameters<typeof navigation.dispatch>[0] | null
  >(null);
  const requestId = useRef(requestKey());
  const pendingInput = useRef<CreateSaleInput | null>(null);
  const submitting = useRef(false);
  const locked = saving || outcome === "unknown";
  const dirty = !receipt && (lines.length > 0 || Boolean(customerId) || Boolean(referenceImage));
  // Leave only after the guard has turned off: dispatching while it is on would be caught again.
  const [confirmedLeave, setConfirmedLeave] = useState<Parameters<typeof navigation.dispatch>[0] | null>(null);
  useEffect(() => { if (confirmedLeave) navigation.dispatch(confirmedLeave); }, [confirmedLeave, navigation]);
  usePreventRemove((dirty || saving) && !confirmedLeave, ({ data }) => {
    if (!submitting.current) setLeaveAction(data.action);
  });

  const applyScan = (bill: ScannedBill, productList = products, customerList = customers) => {
    const known = new Set(productList.map((product) => product.id));
    const scanned = bill.lines.filter((line) => known.has(line.productId));
    setLines(scanned);
    setReferenceImage(bill.referenceImage);
    setLearnedAliases(bill.learnedAliases ?? []);
    const name = bill.customerName?.trim().toLowerCase();
    const named = name ? customerList.find((entry) => !entry.isWalkIn && entry.status === "ACTIVE" && entry.name.trim().toLowerCase() === name) : undefined;
    setCustomerId(named?.id ?? "");
    setRemovedLine(null);
    setReviewing(false);
    setOutcome(null);
    setError(scanned.length < bill.lines.length ? "Some scanned products are no longer available and were left out." : "");
    pendingInput.current = null;
    requestId.current = requestKey();
  };
  const startOver = () => {
    const session = appSession.current;
    setLines([]);
    setCustomerId("");
    setReferenceImage(undefined);
    setLearnedAliases([]);
    setDiscountValue("");
    setMode("full");
    setPaid("");
    setRemovedLine(null);
    setReviewing(false);
    setOutcome(null);
    setError("");
    setResumedDraft(false);
    pendingInput.current = null;
    requestId.current = requestKey();
    if (session) void clearDraft(session, "sale", "quick").catch(() => undefined);
  };
  // Read when a reload finishes, to ask before a scanned bill replaces the lines on screen.
  const hasContent = useRef(false);
  useEffect(() => {
    hasContent.current = lines.length > 0 || Boolean(customerId);
  }, [lines, customerId]);
  const reload = () => {
    setLoading(true);
    setLoadError("");
    setRetry((n) => n + 1);
  };

  useEffect(() => {
    let active = true;
    const session = appSession.current;
    (session ? Promise.all([
      fetchProducts(session),
      fetchCustomers(session),
      fetchInventory(session),
      readDraft(session, "sale", "quick"),
      fetchSales(session),
      readProductFavorites(session).catch(() => ({})),
      // Only decides whether GST can be charged; the server checks it again.
      fetchReceiptShop(session).catch(() => null),
    ]) : Promise.reject(new Error("Sign in before starting a sale.")))
      .then(async ([every, c, i, draft, sales, savedFavorites, shopData]) => {
        if (!active || !session) return;
        const p = billableProducts(every);
        let restored = false;
        setShop(shopData);
        setFavorites(savedFavorites);
        setRecentIds([...new Set([...sales].sort((a, b) => b.saleDate.localeCompare(a.saleDate)).flatMap((sale) => sale.items.map((item) => item.productId)))]);
        if (draft && !draftReady && !savedOnDevice.current) {
          if (sales.some((record) => record.requestId === draft.requestId)) {
            await clearDraft(session, "sale", "quick");
          } else {
            const byId = new Map(p.map((product) => [product.id, product]));
            // Lines for products deleted since the draft was saved are dropped here,
            // so every line on screen has its product.
            const restoredLines = restoreQuickLines(
              decodeDraftLines(draft, (id) => byId.get(id)?.sellingPrice),
              p,
            );
            const restoredCustomer = c.some((entry) => entry.id === draft.contactId) ? draft.contactId : "";
            restored = restoredLines.length > 0 || Boolean(restoredCustomer);
            setResumedDraft(restoredLines.length > 0);
            setLines(restoredLines);
            setCustomerId(restoredCustomer);
            if (draft.discountMode) {
              setDiscountMode(draft.discountMode);
              setDiscountValue(draft.discountValue ?? "");
            }
            if (draft.billDay && draft.billDay < dateKey(new Date())) setSaleDay(draft.billDay);
            if (restoredLines.length < Object.keys(draft.quantities).length)
              setError("Some products in your saved sale are no longer available and were left out.");
            setMode(draft.paymentMode);
            setChargeGstOn(draft.chargeGst === true);
            setPaid(draft.paidInput);
            setDueDate(draft.dueDate);
            setMethod(draft.paymentMethod as CreateSaleInput["paymentMethod"]);
            setReferenceImage(draft.referenceImage);
            setLearnedAliases(draft.learnedAliases ?? []);
            requestId.current = draft.requestId;
          }
        }
        setDraftReady(true);
        setProducts(every);
        setCustomers(c);
        setStock(
          Object.fromEntries(
            i.map((item) => [item.productId, Number(item.quantity)]),
          ),
        );
        // A bill scanned on the scan screen arrives once this form has loaded. It
        // replaces an unfinished draft only after asking.
        const bill = receiveScannedBill(session.businessId);
        if (bill) {
          if (restored || hasContent.current) setPendingScan(bill);
          else applyScan(bill, p, c);
        }
      })
      .catch((cause: unknown) => {
        if (active)
          setLoadError(
            cause instanceof Error
              ? cause.message
              : "Could not load the sale form.",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // Draft restoration only runs when this screen loads or explicitly retries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retry]);

  // Back from adding stock or creating a product: pick up the new stock and products.
  const focusedOnce = useRef(false);
  useFocusEffect(useCallback(() => {
    if (!focusedOnce.current) { focusedOnce.current = true; return; }
    const session = appSession.current;
    if (!session) return;
    let active = true;
    Promise.all([fetchProducts(session), fetchInventory(session)])
      .then(([p, i]) => {
        if (!active) return;
        setProducts(p);
        setStock(Object.fromEntries(i.map((item) => [item.productId, Number(item.quantity)])));
      })
      .catch(() => {});
    return () => { active = false; };
  }, []));

  useEffect(() => {
    if (Platform.OS !== "web" || !dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const productById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);
  // `lineIndex` points back into `lines`, so edits reach the right line even if a
  // line's product is missing and the line is not shown.
  const items = useMemo(() => lines.flatMap((line, lineIndex) => {
    const product = productById.get(line.productId);
    if (!product) return [];
    const option = product.sellingOptions?.find((o) => o.id === line.optionId);
    return [
      {
        ...line,
        lineIndex,
        product,
        option,
        unit: option?.unit ?? product.unit,
        quantity: Number(line.quantity),
        price: Number(line.price),
      },
    ];
  }), [lines, productById]);
  const discountInput = saleDiscountInput(discountMode, discountValue);
  // A shop without a GSTIN cannot charge GST, whatever the switch was left at.
  const chargeGst = chargeGstOn && !chargeGstSwitch("sale", chargeGstOn, shop).disabled;
  const totals = transactionTotals(items, discountInput, chargeGst);
  const discountProblem = discountError(totals.subtotal.toFixed(2), discountInput);
  // With no customer chosen, the bill goes to the shop's walk-in customer.
  const walkIn = customers.find((c) => c.isWalkIn && c.status === "ACTIVE");
  const customer = customerId ? customers.find((c) => c.id === customerId) : walkIn;
  const billCustomerId = customer?.id ?? "";
  // Credit needs a named customer to collect from.
  const walkInCredit = Boolean(customer?.isWalkIn) && mode !== "full";
  const used: Record<string, number> = {};
  const lineErrors: string[] = items.map((item) => {
    if (
      !Number.isFinite(item.quantity) ||
      item.quantity <= 0 ||
      item.quantity >= 1e9
    )
      return "Enter a quantity greater than zero.";
    if (item.optionId && !item.option)
      return "This selling option is no longer available. Remove and add the product again.";
    if (!Number.isFinite(item.price) || item.price <= 0)
      return "Enter a price greater than zero.";
    if (item.option && !Number.isInteger(item.quantity))
      return "Selling options need a whole quantity.";
    const conversion = sellingUnitConversion(
      item.product.unit,
      item.product.piecesPerUnit,
      item.unit,
      item.option?.piecesPerUnit,
    );
    if (!conversion)
      return "This selling option needs a valid stock conversion.";
    const movement =
      (item.quantity *
        (conversion.perOption ? 1 : Number(item.option?.quantity ?? 1)) *
        conversion.numerator) /
      conversion.denominator;
    const pieces =
      movement *
      (conversion.unit === "PIECE" ? 1 : (item.product.piecesPerUnit ?? 1));
    if (
      (item.product.piecesPerUnit || item.product.unit === "PIECE") &&
      Math.abs(pieces - Math.round(pieces)) > 1e-8
    )
      return "Enter a quantity representing whole pieces.";
    if (Math.abs(movement * 1000 - Math.round(movement * 1000)) > 1e-7)
      return "Quantity exceeds supported stock precision.";
    used[item.productId] =
      (used[item.productId] ?? 0) +
      movement /
        (conversion.unit === "PIECE" ? (item.product.piecesPerUnit ?? 1) : 1);
    return lineSectionsError(item.product, item.sections);
  });
  const shortLines = new Set<number>();
  items.forEach((item, index) => {
    if ((used[item.productId] ?? 0) > (stock[item.productId] ?? 0) + 1e-9) {
      lineErrors[index] =
        `Only ${formatQuantity(stock[item.productId] ?? 0, item.product.unit)} available across all bill lines.`;
      shortLines.add(index);
    }
  });
  const paymentValid =
    !discountProblem &&
    !walkInCredit &&
    validDueDate(mode === "full" ? "" : dueDate) &&
    (mode !== "partial" || (Number(paid) > 0 && Number(paid) < totals.total));
  const valid =
    totals.total <= 999999999999.99 &&
    !loading &&
    !loadError &&
    !!billCustomerId &&
    items.length > 0 &&
    !lineErrors.some(Boolean) &&
    paymentValid;
  // `typing` decides what is shown at once; the list itself follows the debounced text.
  const typing = search.trim().length > 0;
  const query = debouncedSearch.trim().toLowerCase();
  const matches = useMemo(() => (query ? matchingProducts(products, query) : []), [products, query]);
  // Only the first matches are drawn inside the form; typing more narrows the list.
  const shownMatches = useMemo(() => capResults(matches, 50), [matches]);
  const suggested = useMemo(
    () => suggestedProducts(products, recentIds, favorites, productGroup),
    [products, recentIds, favorites, productGroup],
  );
  const today = dateKey(new Date());
  const customerMatches = useMemo(
    () => capResults(customers.filter((c) => matchesContactSearch(customerSearch, c.name, c.phone)), 50),
    [customers, customerSearch],
  );
  useEffect(() => {
    const session = appSession.current;
    if (!session || !draftReady || savedOnDevice.current || receipt || loading)
      return;
    if (!lines.length && !customerId && !referenceImage) return;
    const draft: TransactionDraft = {
      version: 1,
      source: "quick",
      kind: "sale",
      requestId: requestId.current,
      updatedAt: new Date().toISOString(),
      contactId: customerId,
      contactName: customer?.name ?? "",
      ...encodeDraftLines(lines),
      ...(referenceImage ? { referenceImage } : {}),
      ...(learnedAliases.length ? { learnedAliases } : {}),
      chargeGst: chargeGstOn,
      ...(discountValue ? { discountMode, discountValue } : {}),
      ...(saleDay ? { billDay: saleDay } : {}),
      paymentMode: mode,
      paidInput: paid,
      dueDate,
      paymentMethod: method,
      step: 1,
      outcome,
    };
    void saveDraft(session, draft, "quick").catch(() =>
      setDraftMessage(
        "Could not save this draft on your device. Keep this screen open.",
      ),
    );
  }, [
    draftReady,
    lines,
    customerId,
    customer?.name,
    chargeGstOn,
    discountMode,
    discountValue,
    saleDay,
    mode,
    paid,
    dueDate,
    method,
    outcome,
    receipt,
    loading,
    referenceImage,
    learnedAliases,
  ]);
  const edit = (index: number, patch: Partial<Line>) => {
    if (locked) return;
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
    setError("");
    setOutcome(null);
  };
  const add = (product: ProductRecord, optionId?: string) => {
    if (locked) return;
    // A pack and loose pieces of one product are separate lines; adding the
    // same kind again increases that line's quantity.
    const index = lines.findIndex((line) => sameLine(line, { productId: product.id, optionId }));
    // Aluminium is weighed: adding it again leaves the kg typed so far.
    if (index >= 0 && isFinishStock(product)) edit(index, {});
    else if (index >= 0)
      edit(index, { quantity: String(Number(lines[index].quantity || 0) + 1) });
    else
      setLines((current) => [
        ...current,
        {
          productId: product.id,
          optionId,
          quantity: isFinishStock(product) ? "" : "1",
          price: String(
            product.sellingOptions?.find((o) => o.id === optionId)
              ?.sellingPrice ?? product.sellingPrice,
          ),
        },
      ]);
    setSearch("");
    setRemovedLine(null);
    setError("");
  };
  const addCustomer = async () => {
    const session = appSession.current;
    if (!session || !customerSearch.trim() || addingCustomer) return;
    setAddingCustomer(true);
    setError("");
    try {
      const c = await createCustomer(session, customerSearch.trim());
      setCustomers((current) => [...current, c]);
      setCustomerId(c.id);
      setPanel(null);
      setCustomerSearch("");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not add customer.",
      );
    } finally {
      setAddingCustomer(false);
    }
  };
  const save = async () => {
    const session = appSession.current;
    if (
      !session ||
      submitting.current ||
      receipt ||
      (!pendingInput.current && !valid)
    )
      return;
    submitting.current = true;
    setSaving(true);
    setError("");
    setOutcome(null);
    const input: CreateSaleInput = pendingInput.current ?? {
      requestId: requestId.current,
      customerId: billCustomerId,
      paymentMethod: method,
      amountPaid:
        mode === "full"
          ? totals.total.toFixed(2)
          : mode === "credit"
            ? "0.00"
            : paid,
      ...(mode !== "full" && dueDate ? { dueDate } : {}),
      ...discountInput,
      chargeGst,
      ...(referenceImage ? { referenceImage } : {}),
      // Today keeps the current time; a backdated day is saved at noon that day.
      saleDate: dayToTimestamp(saleDay || dateKey(new Date())),
      items: items.map((item) => ({
        productId: item.productId,
        sellingOptionId: item.optionId,
        unit: item.unit,
        quantity: String(item.quantity),
        ...sectionsInput(item.product, item.sections),
        sellingPrice: item.price.toFixed(2),
      })),
    };
    pendingInput.current = input;
    try {
      const saved = await createSale(session, input, aliasesStillOnBill(learnedAliases, input.items));
      savedOnDevice.current = true;
      await clearDraft(session, "sale", "quick").catch(() =>
        setDraftMessage("Sale saved, but its draft could not be cleared."),
      );
      setReceipt({
        syncState: saved.syncState,
        syncError: saved.syncError,
        referenceImage: saved.referenceImage,
        id: saved.id,
        kind: "sale",
        gst: saleGstDetails(saved),
        chargeGst: saved.chargeGst,
        date: saved.saleDate,
        invoice: saved.invoiceNumber, documentNumber: saved.documentNumber,
        contact: saved.customer.name,
        contactPhone: saved.customer.phone,
        contactAddress: saved.customer.address,
        total: saved.total,
        subtotal: saved.subtotal,
        discountTotal: saved.discountTotal,
        discountPercent: saved.discountPercent,
        taxTotal: saved.taxTotal,
        amountPaid: saved.amountPaid,
        dueDate: saved.dueDate,
        payments: saved.payments,
        paymentMethod: saved.paymentMethod,
        items: saved.items.map((item) => ({
          id: item.id,
          lineKey: savedLineKey("sale", item),
          name:
            products.find((p) => p.id === item.productId)?.name ??
            item.product?.name ??
            "Product",
          sku: products.find((p) => p.id === item.productId)?.sku,
          quantity: Number(item.quantity),
          sections: item.sections,
          label: item.optionName ?? formatUnitLabel(item.unit ?? "PIECE"), unit: item.optionName ? undefined : item.unit ?? "PIECE",
          price: Number(item.sellingPrice),
          gstRate: item.gstRate,
          taxAmount: item.taxAmount,
          lineTotal: item.lineTotal,
          discountAmount: item.discountAmount,
          hsnCode: item.hsnCode,
        })),
      });
      pendingInput.current = null;
    } catch (cause) {
      const rejected =
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500 &&
        cause.status !== 408;
      setOutcome(rejected ? "rejected" : "unknown");
      if (rejected) {
        pendingInput.current = null;
        requestId.current = requestKey();
      }
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not confirm this sale. Retry safely.",
      );
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };
  const icon = (
    name: React.ComponentProps<typeof Ionicons>["name"],
    label: string,
    onPress: () => void,
    disabled = false,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[styles.icon, disabled && styles.disabled]}
    >
      <Ionicons name={name} color="#243B31" size={20} />
    </Pressable>
  );

  if (receipt)
    return (
      <TransactionReceipt
        data={receipt}
        onBack={() => router.back()}
        onNew={() => {
          savedOnDevice.current = false;
          setDraftMessage("");
          setReceipt(null);
          setLines([]);
          setRemovedLine(null);
          setReviewing(false);
          setShowBreakdown(false);
          setCustomerId("");
          setSearch("");
          setPaid("");
          setDueDate("");
          setMode("full");
          setMethod("CASH");
          setDiscountMode("amount");
          setDiscountValue("");
          setSaleDay("");
          setChargeGstOn(false);
          setReferenceImage(undefined);
          setLearnedAliases([]);
          requestId.current = requestKey();
          reload();
        }}
      />
    );

  return (
    <AppScreen>
      <KeyboardAvoidingView
        style={styles.fill}
        behavior="padding"
      >
        <View style={styles.header}>
          <BackButton onPress={() => router.back()} disabled={saving} />
          <View style={styles.fill}>
            <Text style={styles.title}>New sale</Text>
            <Text style={styles.meta}>
              {customer ? `For ${customer.name}` : "Choose items, then review and save"}
            </Text>
          </View>
        </View>
        <ScrollView
          ref={billScroll}
          onContentSizeChange={() => {
            if (scrollToReview.current) {
              scrollToReview.current = false;
              billScroll.current?.scrollToEnd({ animated: true });
            }
          }}
          style={styles.fill}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        >
          {draftMessage ? (
            <Text style={styles.meta}>{draftMessage}</Text>
          ) : null}
          {loading ? (
            <ActivityIndicator
              accessibilityLabel="Loading the sale form"
              color="#176B50"
            />
          ) : loadError ? (
            <View style={styles.card}>
              <Text accessibilityRole="alert" style={styles.error}>
                {loadError}
              </Text>
              <ActionButton
                title="Try again"
                onPress={reload}
              />
            </View>
          ) : (
            <>
              <View style={styles.search}>
                <Ionicons name="search-outline" size={21} color="#737B77" />
                <TextInput
                  style={styles.searchInput}
                  accessibilityLabel="Search products"
                  placeholder="Name, SKU, barcode or material"
                  placeholderTextColor="#737B77"
                  value={search}
                  editable={!locked}
                  onChangeText={setSearch}
                  autoCapitalize="none"
                />
                {icon(
                  "scan-outline",
                  "Scan barcode",
                  () => setPanel("scanner"),
                  locked,
                )}
              </View>
              {!typing && !reviewing ? (
                <View style={styles.card}>
                  <View style={styles.row}>
                    {(['recent', 'favorites'] as const).map((group) => (
                      <Pressable key={group} accessibilityRole="button" accessibilityState={{ selected: productGroup === group }} onPress={() => setProductGroup(group)} style={[styles.suggestionTab, productGroup === group && styles.selectedTab]}>
                        <Text style={styles.green}>{group === 'recent' ? 'Recent products' : 'Favorites'}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}>
                    {suggested.map((product) => (
                      <View key={product.id} style={styles.suggestion}>
                        <Pressable accessibilityRole="button" accessibilityLabel={`Add ${product.name}`} disabled={locked} onPress={() => add(product)} style={{ gap: 4 }}>
                          <ProductThumbnail uri={product.imageThumbnail ?? product.images?.[0]?.imageThumbnail} size={32} />
                          <Text numberOfLines={2} style={styles.bold}>{product.name}</Text>
                          <Text style={styles.meta}>{money(Number(product.sellingPrice))} / {formatUnitLabel(product.unit)}</Text>
                        </Pressable>
                        {/* Selling options are offered here too, not only in search results. */}
                        {product.sellingOptions?.map((option) => (
                          <Pressable key={option.id} accessibilityRole="button" accessibilityLabel={`Add ${product.name}, ${option.name}, ${money(Number(option.sellingPrice))}`} disabled={locked} onPress={() => add(product, option.id)} style={styles.cardOption}>
                            <Text numberOfLines={1} style={styles.green}>＋ {option.name}</Text>
                          </Pressable>
                        ))}
                      </View>
                    ))}
                    {!suggested.length ? <Text style={styles.meta}>Save favorites using the hearts on the Products screen.</Text> : null}
                  </ScrollView>
                </View>
              ) : null}
              {typing ? (
                <View style={styles.card}>
                  <Text style={styles.bold}>{query ? `Products · ${matches.length}` : "Searching…"}</Text>
                  <View>
                    {!query ? null : matches.length ? (
                      shownMatches.shown.map((p) => (
                        <View key={p.id} style={styles.result}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Add ${p.name}`}
                            disabled={locked}
                            onPress={() => add(p)}
                          >
                            <View style={styles.row}>
                              <ProductThumbnail uri={p.imageThumbnail ?? p.images?.[0]?.imageThumbnail} size={32} />
                              <Text style={[styles.bold, styles.fill]}>{p.name}　＋</Text>
                            </View>
                            <Text style={styles.meta}>
                              {p.sku} · {formatQuantity(stock[p.id] ?? 0, p.unit)} available ·{" "}
                              {money(Number(p.sellingPrice))}
                            </Text>
                          </Pressable>
                          {p.sellingOptions?.map((o) => (
                            <Pressable
                              accessibilityRole="button"
                              key={o.id}
                              disabled={locked}
                              onPress={() => add(p, o.id)}
                              style={styles.option}
                            >
                              <Text style={styles.green}>
                                ＋ {o.name} · {money(Number(o.sellingPrice))}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
                      ))
                    ) : (
                      <>
                        <Text style={styles.meta}>
                          No matching products. Try a different name or barcode.
                        </Text>
                        {can("products.create") ? (
                          <Pressable accessibilityRole="link" onPress={() => router.push("/product/new")} style={styles.breakdownToggle}>
                            <Text style={styles.green}>Create a product ›</Text>
                          </Pressable>
                        ) : null}
                      </>
                    )}
                    {shownMatches.hidden ? (
                      <Text style={[styles.meta, { paddingTop: 10 }]}>{moreResultsHint(shownMatches.hidden)}</Text>
                    ) : null}
                  </View>
                </View>
              ) : null}
              <Text style={styles.section}>Sale items</Text>
              {resumedDraft && items.length > 0 && !locked ? (
                <View style={styles.resumed}>
                  <Text style={[styles.meta, styles.fill]}>Continuing your unfinished sale.</Text>
                  <Pressable accessibilityRole="button" onPress={startOver} hitSlop={8}>
                    <Text style={styles.resumedAction}>Start over</Text>
                  </Pressable>
                </View>
              ) : null}
              {!items.length ? (
                <View style={styles.card}>
                  <Ionicons name="receipt-outline" size={28} color="#176B50" />
                  <Text style={styles.bold}>Start your sale</Text>
                  <Text style={styles.meta}>
                    Search or scan a product to add it. Adjust quantity and
                    price here.
                  </Text>
                  {!products.length && can("products.create") ? (
                    <Pressable accessibilityRole="link" onPress={() => router.push("/product/new")} style={styles.breakdownToggle}>
                      <Text style={styles.green}>No products yet. Create a product ›</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
              {items.map((item, index) => { const lineIndex = item.lineIndex; return (
                <View
                  key={`${item.productId}:${item.optionId ?? ""}`}
                  style={[styles.card, styles.productCard]}
                >
                  <View style={styles.row}>
                    <ProductThumbnail uri={item.product.imageThumbnail ?? item.product.images?.[0]?.imageThumbnail} size={32} />
                    <View style={styles.fill}>
                      <Text style={styles.bold}>
                        {item.product.name}
                        {item.option ? ` · ${item.option.name}` : ""}
                      </Text>
                      <Text style={styles.meta}>
                        {item.product.sku}{item.option ? " · Fixed option price" : ""}
                      </Text>
                    </View>
                    <Text accessibilityLabel="Line total" style={styles.bold}>
                      {money(item.quantity * item.price)}
                    </Text>
                    {icon("close", `Remove ${item.product.name}`, () => {
                      setRemovedLine({ line: { ...lines[lineIndex] }, index: lineIndex });
                      setLines((current) => current.filter((_, i) => i !== lineIndex));
                    }, locked)}
                  </View>
                  <View style={styles.itemRow}>
                      <View style={styles.row}>
                        <Text style={styles.meta}>
                          Sell / {formatUnitLabel(item.unit)}
                        </Text>
                        <TextInput
                          accessibilityLabel={`Price for ${item.product.name}${item.option ? ` ${item.option.name}` : ""}`}
                          editable={!locked && !item.option}
                          keyboardType="decimal-pad"
                          value={lines[lineIndex].price}
                          onChangeText={(value) => {
                            if (/^\d{0,10}(?:\.\d{0,2})?$/.test(value))
                              edit(lineIndex, { price: value });
                          }}
                          style={styles.price}
                        />
                      </View>
                    <View style={styles.itemControls}>
                      <View style={styles.row}>
                        {icon(
                          "remove",
                          `Decrease ${item.product.name}`,
                          () =>
                            edit(lineIndex, {
                              quantity: String(
                                Math.max(
                                  0,
                                  Math.round((item.quantity - 1) * 1000) / 1000,
                                ),
                              ),
                            }),
                          locked,
                        )}
                        <TextInput
                          accessibilityLabel={`Quantity for ${item.product.name}${item.option ? ` ${item.option.name}` : ""}`}
                          keyboardType="decimal-pad"
                          editable={!locked}
                          value={lines[lineIndex].quantity}
                          placeholder={isFinishStock(item.product) ? "kg" : undefined}
                          placeholderTextColor="#9CA3AF"
                          onChangeText={(value) => {
                            if (/^\d{0,9}(?:\.\d{0,3})?$/.test(value))
                              edit(lineIndex, { quantity: value });
                          }}
                          style={styles.quantity}
                        />
                        {icon(
                          "add",
                          `Increase ${item.product.name}`,
                          () =>
                            edit(lineIndex, {
                              quantity: String(
                                Math.round((item.quantity + 1) * 1000) / 1000,
                              ),
                            }),
                          locked,
                        )}
                      </View>
                    </View>
                  </View>
                  {isFinishStock(item.product) ? <SectionFields finishId={item.product.finishId!} finishName={item.product.name.replace(/^Aluminium /, "")} products={everyProduct} rows={item.sections ?? []} stock={stock} disabled={locked} onChange={(sections) => edit(lineIndex, { sections })} style={{ marginTop: 0 }} /> : null}
                  {!lineErrors[index] ? <Text style={styles.meta}>Available: {formatQuantity(stock[item.productId] ?? 0, item.product.unit)}</Text> : null}
                  {lineErrors[index] ? (
                    <Text accessibilityRole="alert" style={styles.error}>
                      {lineErrors[index]}
                    </Text>
                  ) : null}
                  {shortLines.has(index) ? (() => {
                    const fix = stockShortfallFix(stock[item.productId] !== undefined, can("inventory.adjust"));
                    return fix.kind === "ask" ? (
                      <Text style={styles.meta}>{fix.message}</Text>
                    ) : (
                      <Pressable
                        accessibilityRole="link"
                        accessibilityLabel={`Add stock for ${item.product.name}`}
                        onPress={() =>
                          fix.kind === "adjust"
                            ? router.push({ pathname: "/inventory/adjust", params: { productId: item.productId } })
                            : router.push({ pathname: "/product/[id]", params: { id: item.productId } })
                        }
                        style={styles.breakdownToggle}
                      >
                        <Text style={styles.green}>Add stock ›</Text>
                      </Pressable>
                    );
                  })() : null}
                </View>
              ); })}
              {removedLine ? (
                <View style={[styles.row, styles.card]}>
                  <Text style={styles.meta}>Item removed</Text>
                  <Pressable accessibilityRole="button" disabled={locked} style={styles.breakdownToggle} onPress={() => {
                    const removed = removedLine;
                    setLines((current) => {
                      if (current.some((line) => sameLine(line, removed.line))) return current;
                      const next = [...current];
                      next.splice(Math.min(removed.index, next.length), 0, removed.line);
                      return next;
                    });
                    setRemovedLine(null);
                  }}><Text style={styles.green}>Undo</Text></Pressable>
                </View>
              ) : null}
              {reviewing ? (
                <>
                  <Text style={styles.section}>Review sale</Text>
                  {referenceImage ? (
                    <SaleReferencePhoto value={referenceImage} onChange={locked ? undefined : setReferenceImage} disabled={locked} />
                  ) : null}
                  <View style={styles.card} pointerEvents={locked ? "none" : "auto"}>
                    <Text style={styles.meta}>Sale date{saleDay ? " · backdated" : " · today"}</Text>
                    <DatePicker value={saleDay || today} onChange={(value) => { setSaleDay(value && value < dateKey(new Date()) ? value : ""); setOutcome(null); }} maximumDate={today} title="Select sale date" clearLabel="Use today" />
                  </View>

              <Pressable
                accessibilityRole="button"
                disabled={locked}
                onPress={() => setPanel("payment")}
                style={[styles.card, styles.row]}
              >
                <View style={styles.fill}>
                  <Text style={styles.meta}>Payment &amp; details</Text>
                  <Text style={styles.bold}>
                    {paymentMethodLabel(method)} ·{" "}
                    {mode === "full"
                      ? "Fully paid"
                      : mode === "partial"
                        ? "Partial"
                        : "Credit"}
                    {totals.discount > 0 ? ` · ${money(totals.discount)} off` : ""}
                  </Text>
                  {!paymentValid ? (
                    <Text style={styles.error}>
                      {walkInCredit
                        ? "Walk-in sales must be paid in full"
                        : "Check payment details"}
                    </Text>
                  ) : null}
                </View>
                <Ionicons name="chevron-forward" size={22} color="#737B77" />
              </Pressable>
                </>
              ) : null}
            </>
          )}
          <TransactionSaveNotice
            kind="sale"
            saving={saving}
            outcome={outcome}
            error={error}
            onEdit={() => setOutcome(null)}
            onActivity={() => router.push("/(tabs)/sales")}
          />
          {outcome === "unknown" && !saving ? (
            <Pressable accessibilityRole="button" onPress={() => setConfirmEdit(true)} style={styles.breakdownToggle}>
              <Text style={styles.green}>Not saved? Edit this sale</Text>
            </Pressable>
          ) : null}
          {reviewing ? <View style={styles.summary}>
            <ChargeGstSwitch kind="sale" value={chargeGst} onChange={setChargeGstOn} shop={shop} disabled={locked} />
            <View style={styles.row}>
              <Text style={styles.bold}>Total amount</Text>
              <Text style={styles.amount}>{money(totals.total)}</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Sale breakdown"
              accessibilityState={{ expanded: showBreakdown }}
              onPress={() => setShowBreakdown((current) => !current)}
              style={[styles.row, styles.breakdownToggle]}
            >
              <Text style={styles.meta}>
                {items.length} item{items.length === 1 ? "" : "s"} · {showBreakdown ? "Hide breakdown" : "View breakdown"}
              </Text>
              <Ionicons name={showBreakdown ? "chevron-up" : "chevron-down"} size={18} color="#176B50" />
            </Pressable>
            {showBreakdown ? (
              <View style={styles.breakdown}>
                <View style={styles.row}>
                  <Text style={styles.meta}>{chargeGst ? "Subtotal (before GST)" : "Subtotal"}</Text>
                  <Text style={styles.body}>{money(totals.subtotal)}</Text>
                </View>
                {totals.discount > 0 ? (
                  <View style={styles.row}>
                    <Text style={styles.meta}>{chargeGst ? "Discount (before GST)" : "Discount"}</Text>
                    <Text style={styles.body}>−{money(totals.discount)}</Text>
                  </View>
                ) : null}
                {chargeGst ? (
                  <View style={styles.row}>
                    <Text style={styles.meta}>GST</Text>
                    <Text style={styles.body}>{money(totals.tax)}</Text>
                  </View>
                ) : null}
                <Text style={styles.meta}>{chargeGst ? "Total includes GST at each product’s rate." : "No GST is charged on this sale."}</Text>
              </View>
            ) : null}
          </View> : null}
          {reviewing ? (
              <Pressable
                accessibilityRole="button"
                disabled={locked}
                style={[styles.customer, styles.row]}
                onPress={() => setPanel("customer")}
              >
                <Ionicons name="person-outline" size={21} color="#176B50" />
                <Text style={[styles.body, styles.fill]}>
                  {customer ? `Customer · ${customer.name}` : "Choose customer"}
                </Text>
                <Text style={styles.green}>
                  {customer ? "Change" : "Select"}
                </Text>
              </Pressable>
          ) : null}
        </ScrollView>
        <View style={styles.footer}>
          {reviewing ? (
            <Pressable accessibilityRole="button" disabled={locked} style={styles.breakdownToggle} onPress={() => {
              setReviewing(false);
              billScroll.current?.scrollTo({ y: 0, animated: true });
            }}>
              <Text style={styles.green}>← Back to products</Text>
            </Pressable>
          ) : null}
          <FormError message={saving || outcome ? "" : error} />
          {reviewing && !loading && !loadError && !billCustomerId ? (
            <Text accessibilityRole="alert" style={styles.error}>Choose a customer to save this sale.</Text>
          ) : null}
          <ActionButton fullWidth
            title={
              !reviewing
                ? `Review sale · ${items.length} item${items.length === 1 ? "" : "s"}`
                : saving
                ? "Saving sale…"
                : outcome === "unknown"
                  ? "Retry saving this sale"
                  : `✓  Save sale · ${money(totals.total)}`
            }
            disabled={reviewing ? saving || (!valid && outcome !== "unknown") : loading || !!loadError || !items.length || lineErrors.some(Boolean)}
            onPress={() => {
              if (!reviewing) {
                scrollToReview.current = true;
                setReviewing(true);
              } else {
                void save();
              }
            }}
          />
        </View>
        <Modal
          visible={panel !== null}
          transparent
          animationType="slide"
          onRequestClose={() => {
            if (!addingCustomer) setPanel(null);
          }}
        >
          <KeyboardAvoidingView
            style={styles.backdrop}
            behavior={Platform.OS === "ios" ? "padding" : "height"}
          >
            <View
              style={[
                styles.sheet,
                { paddingBottom: Math.max(20, insets.bottom) },
              ]}
            >
              <View style={styles.row}>
                <Text style={styles.section}>
                  {panel === "customer"
                    ? "Choose customer"
                    : panel === "payment"
                      ? "Payment & details"
                      : "Scan barcode"}
                </Text>
                {icon(
                  "close",
                  "Close panel",
                  () => setPanel(null),
                  addingCustomer,
                )}
              </View>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                automaticallyAdjustKeyboardInsets
              >
                {panel === "customer" ? (
                  <>
                    <TextInput
                      accessibilityLabel="Search or add customer"
                      placeholder="Customer name or phone"
                      value={customerSearch}
                      onChangeText={setCustomerSearch}
                      style={styles.input}
                      autoFocus
                      editable={!addingCustomer}
                    />
                    {customerMatches.shown.map((c) => (
                        <Pressable
                          accessibilityRole="button"
                          key={c.id}
                          disabled={addingCustomer}
                          onPress={() => {
                            setCustomerId(c.id);
                            setPanel(null);
                            setCustomerSearch("");
                          }}
                          style={styles.result}
                        >
                          <Text style={styles.bold}>
                            {c.name}
                            {c.id === billCustomerId ? " ✓" : ""}
                          </Text>
                          {c.phone ? (
                            <Text style={styles.meta}>{c.phone}</Text>
                          ) : null}
                        </Pressable>
                      ))}
                    {customerMatches.hidden ? (
                      <Text style={[styles.meta, { paddingVertical: 10 }]}>{moreResultsHint(customerMatches.hidden)}</Text>
                    ) : null}
                    {customerSearch.trim() &&
                    !customers.some(
                      (c) =>
                        c.name.toLowerCase() ===
                        customerSearch.trim().toLowerCase(),
                    ) ? (
                      <ActionButton
                        title={
                          addingCustomer
                            ? "Adding customer…"
                            : `Add “${customerSearch.trim()}”`
                        }
                        disabled={addingCustomer}
                        onPress={() => void addCustomer()}
                      />
                    ) : null}
                    {error ? (
                      <Text accessibilityRole="alert" style={styles.error}>
                        {error}
                      </Text>
                    ) : null}
                  </>
                ) : panel === "payment" ? (
                  <>
                    <TransactionFinanceFields
                      kind="sale"
                      total={totals.total}
                      subtotal={totals.subtotal}
                      tax={totals.tax}
                      chargeGst={chargeGst}
                      discount={{
                        mode: discountMode,
                        value: discountValue,
                        amount: totals.discount,
                        error: discountProblem,
                        onMode: (value) => {
                          setDiscountMode(value);
                          setDiscountValue("");
                        },
                        onValue: setDiscountValue,
                      }}
                      mode={mode}
                      onMode={setMode}
                      paid={paid}
                      onPaid={setPaid}
                      dueDate={dueDate}
                      onDueDate={setDueDate}
                      method={method}
                      onMethod={(value) =>
                        setMethod(value as CreateSaleInput["paymentMethod"])
                      }
                    />
                    {walkInCredit ? (
                      <FormError message={WALK_IN_PAYMENT_MESSAGE} />
                    ) : null}
                    <ActionButton title="Done" onPress={() => setPanel(null)} />
                  </>
                ) : panel === "scanner" ? (
                  <BarcodeScanner
                    onScanned={(code) => {
                      const p = productForCode(products, code);
                      setPanel(null);
                      if (p) add(p);
                      else {
                        setSearch(code);
                        setError(
                          "No product matched that barcode. Search by name or SKU.",
                        );
                      }
                    }}
                  />
                ) : null}
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </Modal>
        <ConfirmationDialog
          visible={!!pendingScan}
          title="Replace the unfinished sale?"
          message="You have an unsaved sale on this device. Replace its items with the lines from the scanned bill?"
          confirmLabel="Use scanned bill"
          cancelLabel="Keep current sale"
          onCancel={() => setPendingScan(null)}
          onConfirm={() => {
            if (pendingScan) applyScan(pendingScan);
            setPendingScan(null);
          }}
        />
        <ConfirmationDialog
          visible={confirmEdit}
          title="Edit this sale?"
          message="It may already be saved. Check Activity first. If it was saved, saving again keeps the first version and does not add a second sale."
          confirmLabel="Edit sale"
          cancelLabel="Cancel"
          onCancel={() => setConfirmEdit(false)}
          onConfirm={() => {
            setConfirmEdit(false);
            // The same request ID is kept, so the server still treats the next
            // save as this sale: it can't be recorded twice.
            pendingInput.current = null;
            setOutcome(null);
            setError("");
          }}
        />
        <ConfirmationDialog
          visible={!!leaveAction}
          title={
            outcome === "unknown"
              ? "Sale not confirmed yet"
              : "Leave this sale?"
          }
          message={
            outcome === "unknown"
              ? "Check Sales history before starting another sale. This sale may already have been saved."
              : "Your unfinished sale is saved on this device. Open New sale to continue it."
          }
          confirmLabel="Leave sale"
          cancelLabel="Keep editing"
          onCancel={() => setLeaveAction(null)}
          onConfirm={() => {
            if (leaveAction) {
              const action = leaveAction;
              setLeaveAction(null);
              setConfirmedLeave(action);
            }
          }}
        />
      </KeyboardAvoidingView>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  suggestionTab: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 8 },
  selectedTab: { backgroundColor: '#E7F2ED' },
  suggestion: { width: 142, padding: 10, gap: 4, borderWidth: 1, borderColor: '#DEE5E1', borderRadius: 10 },
  cardOption: { minHeight: 36, justifyContent: 'center', paddingHorizontal: 8, backgroundColor: '#F3F5F4', borderRadius: 8 },
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  itemRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  itemControls: { flex: 1, minWidth: 148 },
  header: {
    backgroundColor: "#FFFFFF",
    minHeight: 64,
    paddingHorizontal: 16,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  title: { fontSize: 24, fontWeight: "800", color: "#24332A" },
  content: {
    padding: 20,
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
    gap: 12,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  card: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#DEE5E1",
    borderRadius: 15,
    padding: 12,
    gap: 10,
  },
  productCard: { backgroundColor: "#EDF5F0", borderColor: "#CFDFD5" },
  meta: { color: "#737B77", fontSize: 12, lineHeight: 18, flexShrink: 1 },
  body: { color: "#24332A", fontSize: 14, flexShrink: 1 },
  bold: { color: "#24332A", fontSize: 14, fontWeight: "700", flexShrink: 1 },
  green: { color: "#176B50", fontSize: 12, fontWeight: "700" },
  section: { color: "#24332A", fontSize: 16, fontWeight: "700" },
  resumed: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, backgroundColor: "#FFF6E5" },
  resumedAction: { color: "#176B50", fontSize: 14, fontWeight: "800" },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderColor: "#DEE5E1",
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    paddingLeft: 12,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    color: "#24332A",
    fontSize: 13,
  },
  customer: {
    backgroundColor: "#FFFFFF",
    padding: 12,
    borderRadius: 10,
    minHeight: 44,
  },
  icon: {
    width: 44,
    minHeight: 44,
    flexShrink: 0,
    borderRadius: 9,
    backgroundColor: "#F2F5F3",
    alignItems: "center",
    justifyContent: "center",
  },
  price: {
    backgroundColor: "#E7F2ED",
    color: "#176B50",
    borderRadius: 7,
    paddingHorizontal: 8,
    minHeight: 44,
    minWidth: 48,
    maxWidth: 90,
    flexShrink: 1,
    fontSize: 12,
    fontWeight: "700",
  },
  quantity: {
    flex: 1,
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 3,
    borderWidth: 1,
    borderColor: "#DEE5E1",
    borderRadius: 8,
    textAlign: "center",
    color: "#24332A",
    fontSize: 13,
    fontWeight: "700",
  },
  footer: {
    backgroundColor: "#FFFFFF",
    borderTopWidth: 1,
    borderColor: "#DEE5E1",
    padding: 16,
    gap: 12,
    width: "100%",
  },
  summary: {
    padding: 12,
    backgroundColor: "#F3F5F4",
    borderWidth: 1,
    borderColor: "#DEE5E1",
    borderRadius: 13,
    gap: 6,
  },
  breakdownToggle: { minHeight: 44 },
  breakdown: { borderTopWidth: 1, borderColor: "#DEE5E1", paddingTop: 10, gap: 8 },
  amount: { color: "#176B50", fontSize: 26, fontWeight: "800", flexShrink: 1 },
  error: { color: "#A74737", fontSize: 12, lineHeight: 18 },
  disabled: { opacity: 0.4 },
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(20,31,25,0.4)",
  },
  sheet: {
    maxHeight: "85%",
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 20,
    gap: 16,
  },
  input: {
    borderWidth: 1,
    borderColor: "#DEE5E1",
    borderRadius: 10,
    padding: 12,
    minHeight: 48,
    color: "#24332A",
  },
  result: {
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderColor: "#E7ECE9",
    gap: 8,
  },
  option: { padding: 10, backgroundColor: "#F3F5F4", borderRadius: 8 },
});
