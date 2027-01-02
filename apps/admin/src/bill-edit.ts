import { billEditBlockReason, billEditSettlement, discountError, isAluminiumSection, isFinishStock, WALK_IN_EDIT_MESSAGE } from "@invento/shared";
import { lineSections, savedWeighedDrafts, weighedBody, weighedError, type BundleBody, type SavedBundle, type SavedSection, type SectionBody, type WeighedDraft } from "./aluminium-model.ts";
import { saleTotals, type SaleProduct } from "./sale-model.ts"; // with the extension, so node can load it in tests

// Editing the items of a saved sale or purchase from its edit panel (owners
// and admins). The form starts from the server's copy of the bill; these
// helpers turn it into editable lines, preview the new total and the refund
// with the same arithmetic the API uses, and build the request. They follow
// the phone's services/bill-edit.ts so both apps behave alike.

type Value = string | number | null | undefined;
export type EditKind = "sale" | "purchase";
/** A line as edited: a sale line is its product, selling option and unit; a purchase has one line per product. */
export type EditLine = { productId: string; optionId?: string; unit?: string; quantity: string; price: string } & WeighedDraft;
export type EditProduct = Pick<SaleProduct, "id" | "name" | "unit" | "gstRate" | "sellingPrice" | "sellingOptions" | "finishId" | "section" | "pieceLengthFeet"> & {
  sku?: string;
  barcode?: string | null;
  category?: string | null;
  purchasePrice?: Value;
  status?: string;
};
export type EditableBill = {
  id: string;
  status?: string;
  total?: Value;
  returnedTotal?: Value;
  returns?: unknown[];
  amountPaid?: Value;
  revision?: number;
  chargeGst?: boolean | null;
  discountTotal?: Value;
  discountPercent?: Value;
  customer?: { isWalkIn?: boolean | null } | null;
  items?: { productId: string; sellingOptionId?: string | null; unit?: string | null; quantity: Value; sellingPrice?: Value; purchasePrice?: Value; pieceCount?: number | null; sections?: SavedSection[]; bundles?: SavedBundle[] | null }[];
};
export type EditForm = { lines: EditLine[]; chargeGst: boolean; discountMode: "amount" | "percent"; discountValue: string };

const quantityText = (value: Value) => String(Number(Number(value ?? 0).toFixed(3)));
const priceText = (value: Value) => String(Number(Number(value ?? 0).toFixed(2)));
// An unfinished "10." counts as 10 while it is typed.
const typed = (value: string) => value.trim().replace(/\.$/, "");

export const editLineKey = (line: Pick<EditLine, "productId" | "optionId" | "unit">) =>
  [line.productId, line.optionId ?? "", line.unit ?? ""].join("::");

/** The discount as the API takes it: an amount or a percentage, nothing when blank. */
export function saleDiscountInput(mode: "amount" | "percent", value: string): { discountAmount?: string; discountPercent?: string } {
  const text = typed(value);
  if (!text) return {};
  return mode === "percent" ? { discountPercent: text } : { discountAmount: text };
}

/** Whether "Edit items" is offered: a completed bill without returns, with prices shown, for a role that may edit. */
export function canEditBill(bill: Pick<EditableBill, "status" | "total" | "returnedTotal" | "returns">, mayEdit: boolean): boolean {
  if (!mayEdit || bill.total == null) return false;
  return !billEditBlockReason({ status: bill.status ?? "COMPLETED", returnedTotal: bill.returnedTotal, returnCount: bill.returns?.length });
}

/** The form for a bill as it is now: its lines, GST choice and (sales) discount as entered. */
export function editFormFromBill(kind: EditKind, bill: EditableBill): EditForm {
  const lines = (bill.items ?? []).map((item): EditLine =>
    kind === "sale"
      ? { productId: item.productId, ...(item.sellingOptionId ? { optionId: item.sellingOptionId } : {}), ...(item.unit ? { unit: item.unit } : {}), quantity: quantityText(item.quantity), price: priceText(item.sellingPrice), ...savedWeighedDrafts(item) }
      : { productId: item.productId, quantity: quantityText(item.quantity), price: priceText(item.purchasePrice), ...savedWeighedDrafts(item) },
  );
  const percent = Number(bill.discountPercent ?? 0);
  const amount = Number(bill.discountTotal ?? 0);
  return {
    lines,
    chargeGst: bill.chargeGst !== false,
    discountMode: percent > 0 ? "percent" : "amount",
    discountValue: kind === "purchase" ? "" : percent > 0 ? String(percent) : amount > 0 ? amount.toFixed(2) : "",
  };
}

/** Adds a product (in a selling option, for sales) to the form; the same kind of line again adds one to its quantity. */
export function addEditLine(kind: EditKind, lines: EditLine[], product: EditProduct, optionId?: string): EditLine[] {
  const option = kind === "sale" && optionId ? product.sellingOptions?.find((entry) => entry.id === optionId) : undefined;
  const aluminium = isFinishStock(product);
  // Aluminium is weighed: its kg is typed, not assumed.
  const quantity = aluminium ? "" : "1";
  const sections = aluminium ? { sections: [] } : {};
  const line: EditLine =
    kind === "sale"
      ? { ...sections, productId: product.id, ...(option ? { optionId: option.id } : {}), unit: option?.unit ?? product.unit, quantity, price: priceText(option?.sellingPrice ?? product.sellingPrice) }
      : { ...sections, productId: product.id, quantity, price: product.purchasePrice == null ? "" : priceText(product.purchasePrice) };
  const index = lines.findIndex((entry) => editLineKey(entry) === editLineKey(line));
  if (index < 0) return [...lines, line];
  if (aluminium) return lines;
  return lines.map((entry, i) => (i === index ? { ...entry, quantity: quantityText(Number(entry.quantity || 0) + 1) } : entry));
}

/** The price a line is charged at: a selling option's current price, otherwise what was typed. */
export function linePrice(line: EditLine, product: EditProduct | undefined): string {
  const option = line.optionId ? product?.sellingOptions?.find((entry) => entry.id === line.optionId) : undefined;
  return option ? priceText(option.sellingPrice) : typed(line.price);
}

/** What is wrong with a line as typed, or ''. */
export function editLineError(line: EditLine, product: EditProduct | undefined): string {
  if (!product) return "This product could not be loaded. Remove this line.";
  if (line.optionId && !product.sellingOptions?.some((entry) => entry.id === line.optionId)) return "This selling option is no longer available. Remove this line.";
  const quantity = typed(line.quantity);
  if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0) return "Enter a quantity greater than zero.";
  if (line.optionId && !Number.isInteger(Number(quantity))) return "Enter a whole number of options.";
  if (!line.optionId && line.unit === "PIECE" && !Number.isInteger(Number(quantity))) return "Enter whole pieces.";
  const price = linePrice(line, product);
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(price) || Number(price) <= 0) return "Enter a price greater than zero.";
  return weighedError(product, line);
}

/** Products a supplier offers: those on its list or in its categories; every product when it has no list. A supplier given a section (`sections`) offers its finish. */
export function supplierOffersProduct(
  supplier: { categories?: string[] | null; productIds?: string[] | null } | null | undefined,
  product: Pick<EditProduct, "id" | "category" | "finishId" | "section">,
  sections: readonly object[] = [],
): boolean {
  if (!supplier) return false;
  if (!supplier.categories?.length && !supplier.productIds?.length) return true;
  if (isFinishStock(product) && (sections as Pick<EditProduct, "id" | "finishId" | "section">[]).some((entry) => isAluminiumSection(entry) && entry.finishId === product.finishId && supplier.productIds?.includes(entry.id))) return true;
  return Boolean(supplier.productIds?.includes(product.id) || (product.category && supplier.categories?.includes(product.category)));
}

/** Active products matching a search by name, SKU or barcode that can be added (for purchases, only what the supplier offers). */
export function productMatches(
  kind: EditKind,
  catalog: EditProduct[],
  query: string,
  supplier?: { categories?: string[] | null; productIds?: string[] | null } | null,
): EditProduct[] {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  return catalog
    .filter((product) => (product.status ?? "ACTIVE") === "ACTIVE")
    .filter((product) => !isAluminiumSection(product))
    .filter((product) => kind === "sale" || supplierOffersProduct(supplier, product, catalog))
    .filter((product) => [product.name, product.sku ?? "", product.barcode ?? ""].some((value) => value.toLowerCase().includes(text)))
    .slice(0, 6);
}

export type EditPreview = {
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  /** The new total as sent to the API (expectedTotal). */
  totalText: string;
  /** Paid above the new total, refunded on save; what is still due after it. */
  refund: string;
  balanceDue: string;
  lineErrors: Record<string, string>;
  discountError: string;
  error: string;
};

const discountKey = (kind: EditKind, form: EditForm) => {
  if (kind === "purchase") return "";
  const input = saleDiscountInput(form.discountMode, form.discountValue);
  const value = Number(input.discountAmount ?? input.discountPercent ?? 0);
  return value > 0 ? `${input.discountPercent !== undefined ? "%" : "₹"}${value}` : "";
};
const sameForm = (kind: EditKind, a: EditForm, b: EditForm) =>
  a.chargeGst === b.chargeGst &&
  discountKey(kind, a) === discountKey(kind, b) &&
  a.lines.length === b.lines.length &&
  a.lines.every(
    (line, index) =>
      editLineKey(line) === editLineKey(b.lines[index]) &&
      Number(typed(line.quantity)) === Number(typed(b.lines[index].quantity)) &&
      Number(typed(line.price)) === Number(typed(b.lines[index].price)) &&
      JSON.stringify(line.bundles ?? line.sections ?? []) === JSON.stringify(b.lines[index].bundles ?? b.lines[index].sections ?? []),
  );

/**
 * Previews the edited bill: totals priced exactly as for a new bill (a sale's
 * discount split before GST, GST per line at each product's current rate), and
 * how money already paid is settled. error is the first reason it cannot be
 * saved; lines with an error are left out of the totals until fixed.
 */
export function billEditPreview(kind: EditKind, bill: EditableBill, form: EditForm, products: Record<string, EditProduct>): EditPreview {
  const discount = kind === "sale" ? saleDiscountInput(form.discountMode, form.discountValue) : {};
  const lineErrors: Record<string, string> = Object.fromEntries(
    form.lines.map((line) => [editLineKey(line), editLineError(line, products[line.productId])]).filter(([, error]) => error),
  );
  const valid = form.lines.filter((line) => !lineErrors[editLineKey(line)]);
  const priced = valid.map((line) => ({ product: products[line.productId] as SaleProduct, quantity: typed(line.quantity), price: linePrice(line, products[line.productId]) }));
  let totals = { subtotal: 0, discount: 0, tax: 0, total: 0 };
  let problem = "";
  let tooLarge = "";
  try {
    totals = saleTotals(priced, {}, form.chargeGst);
    problem = kind === "sale" ? discountError(totals.subtotal.toFixed(2), discount) : "";
    if (!problem) totals = saleTotals(priced, discount, form.chargeGst);
  } catch (e) {
    tooLarge = (e as Error).message;
  }
  const totalText = totals.total.toFixed(2);
  const settlement = billEditSettlement({ amountPaid: bill.amountPaid == null ? null : Number(bill.amountPaid).toFixed(2), total: totalText });
  const invalid = form.lines.find((line) => lineErrors[editLineKey(line)]);
  const walkIn = kind === "sale" && !!bill.customer?.isWalkIn && (bill.amountPaid == null || totals.total > Number(bill.amountPaid) + 1e-9);
  const error = !form.lines.length
    ? "Add at least one item."
    : invalid
      ? `${products[invalid.productId]?.name ?? "Item"}: ${lineErrors[editLineKey(invalid)]}`
      : problem || tooLarge || (walkIn ? WALK_IN_EDIT_MESSAGE : sameForm(kind, form, editFormFromBill(kind, bill)) ? "Change an item, quantity, price, discount or GST to save." : "");
  return { ...totals, totalText, refund: settlement.refund, balanceDue: settlement.balanceDue, lineErrors, discountError: problem, error };
}

export type SaleEditInput = {
  requestId: string; revision?: number; reason: string; chargeGst: boolean; discountAmount?: string; discountPercent?: string; expectedTotal: string; expectedRefund: string; refundMethod?: string;
  items: { productId: string; sellingOptionId?: string; unit?: string; quantity: string; sections?: SectionBody[]; sellingPrice: string }[];
};
export type PurchaseEditInput = {
  requestId: string; revision?: number; reason: string; chargeGst: boolean; expectedTotal: string; expectedRefund: string; refundMethod?: string;
  items: { productId: string; quantity: string; sections?: SectionBody[]; bundles?: BundleBody[]; purchasePrice: string }[];
};

/** The request for PUT /sales/:id/items or /purchases/:id/items: the refund shown (the API refuses the edit if a payment since changes it), and the refund method only when money goes back. */
export function billEditInput(
  kind: EditKind,
  bill: EditableBill,
  form: EditForm,
  products: Record<string, EditProduct>,
  extra: { requestId: string; reason: string; refundMethod: string },
): SaleEditInput | PurchaseEditInput {
  const preview = billEditPreview(kind, bill, form, products);
  const common = {
    requestId: extra.requestId,
    ...(bill.revision ? { revision: bill.revision } : {}),
    reason: extra.reason.trim(),
    chargeGst: form.chargeGst,
    expectedTotal: preview.totalText,
    expectedRefund: preview.refund,
    ...(Number(preview.refund) > 0 ? { refundMethod: extra.refundMethod } : {}),
  };
  const price = (line: EditLine) => Number(linePrice(line, products[line.productId])).toFixed(2);
  if (kind === "purchase")
    return { ...common, items: form.lines.map((line) => ({ productId: line.productId, quantity: quantityText(typed(line.quantity)), ...weighedBody(products[line.productId], line), purchasePrice: price(line) })) };
  return {
    ...common,
    ...saleDiscountInput(form.discountMode, form.discountValue),
    items: form.lines.map((line) => ({
      productId: line.productId,
      ...(line.optionId ? { sellingOptionId: line.optionId } : line.unit ? { unit: line.unit } : {}),
      quantity: quantityText(typed(line.quantity)),
      ...lineSections(products[line.productId], line.sections),
      sellingPrice: price(line),
    })),
  };
}

const editedFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** "Edited · 1 Nov 2026, 10:12 am" and the reason; null when the bill was never edited. */
export function editedSummary(bill: { editedAt?: Value; editReason?: string | null }): { title: string; reason: string } | null {
  if (!bill.editedAt) return null;
  const time = new Date(String(bill.editedAt));
  const date = Number.isNaN(time.getTime()) ? "" : editedFormat.format(time);
  return { title: date ? `Edited · ${date}` : "Edited", reason: bill.editReason?.trim() ?? "" };
}

type BillLineDetails = { productId: string; sellingOptionId?: string | null; optionName?: string | null; unit?: string | null; gstRate?: Value; sellingPrice?: Value; purchasePrice?: Value; sections?: SavedSection[]; product?: { name?: string; unit?: string } | null };

/**
 * A product the bill still holds but that could not be loaded (deleted or no
 * longer visible): its line keeps the name, unit, option and GST rate it was
 * sold or bought with, so the line can stay on the bill.
 */
export function productFromLines(kind: EditKind, items: BillLineDetails[], productId: string): EditProduct {
  const lines = items.filter((item) => item.productId === productId);
  const first = lines[0];
  return {
    id: productId,
    name: first?.product?.name ?? "Product",
    unit: first?.product?.unit ?? first?.unit ?? "PIECE",
    gstRate: first?.gstRate == null ? undefined : String(first.gstRate),
    status: "INACTIVE",
    // Its sections say it is a finish; which one no longer matters.
    ...(first?.sections?.length ? { finishId: "unknown" } : {}),
    sellingPrice: String(first?.sellingPrice ?? 0),
    purchasePrice: first?.purchasePrice == null ? null : String(first.purchasePrice),
    sellingOptions:
      kind === "sale"
        ? lines.filter((item) => item.sellingOptionId).map((item) => ({ id: String(item.sellingOptionId), name: item.optionName ?? "Option", unit: item.unit ?? "PIECE", sellingPrice: String(item.sellingPrice ?? 0) }))
        : [],
  };
}

/** The API refused a bill edit because the bill or its prices changed since the form was loaded. */
export function isBillChangedError(status: number | undefined, message: string): boolean {
  return status === 409 && /changed while you were editing/i.test(message);
}
