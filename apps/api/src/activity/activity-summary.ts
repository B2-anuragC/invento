// Short, readable activity summaries. They name what was affected; they never
// copy a whole record or the values of edited fields.
import { inventoryMovementLabel, piecesText } from '@invento/shared';
import { Prisma } from '@prisma/client';

type Value = { toString(): string } | null | undefined;

const rupees = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ₹1,250.00, with Indian digit grouping (₹12,50,000.00). */
export function money(value: Value): string {
  return `₹${rupees.format(Number(value?.toString() ?? 0))}`;
}

const units: Record<string, string> = {
  PIECE: 'pieces', KG: 'kg', GRAM: 'g', LITRE: 'litres', MILLILITRE: 'ml', METRE: 'metres',
  SQUARE_FOOT: 'sq ft', FOOT: 'ft', PACK: 'packs', BOX: 'boxes', DOZEN: 'dozen', OTHER: 'units',
};
const quantity = (value: Value) => String(Number(value?.toString() ?? 0));
const amount = (value: Value, unit: string) => `${quantity(value)} ${units[unit] ?? unit.toLowerCase()}`;

const same = (a: unknown, b: unknown) => {
  const blank = (v: unknown) => v === null || v === undefined || v === '';
  if (blank(a) && blank(b)) return true;
  if (blank(a) || blank(b)) return false;
  const text = (v: unknown) =>
    v instanceof Date ? v.toISOString() : Prisma.Decimal.isDecimal(v) ? v.toString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const [x, y] = [text(a), text(b)];
  // Decimals arrive as strings ("12.00") and Prisma.Decimal ("12").
  return x === y || (/^-?\d+(\.\d+)?$/.test(x) && /^-?\d+(\.\d+)?$/.test(y) && Number(x) === Number(y));
};

/** Labels of the fields in `input` whose value differs from `before`; fields without a label are ignored. */
export function changedFields(before: Record<string, unknown>, input: Record<string, unknown>, labels: Record<string, string>): string[] {
  return Object.keys(labels).filter((key) => key in input && input[key] !== undefined && !same(before[key], input[key])).map((key) => labels[key]);
}

export const changedText = (fields: string[]) => `changed: ${fields.join(', ')}`;

/** "Rice 1kg (RICE-001)" */
export const productName = (product: { name: string; sku: string }) => `${product.name} (${product.sku})`;

/** "INV/2026-27/0012 · ₹1,250.00 · Ravi Traders" */
export function billSummary(bill: { documentNumber?: string | null; invoiceNumber?: string | null; total: Value }, party: string): string {
  return [billNumber(bill), money(bill.total), party].join(' · ');
}
export const billNumber = (bill: { documentNumber?: string | null; invoiceNumber?: string | null; id?: string }) =>
  bill.documentNumber || bill.invoiceNumber || bill.id || 'Bill';

/** "Rice (R-1) · Damaged −2 kg · stock 10 → 8 kg", or "… · Opening stock 25 pieces". */
export function stockSummary(product: { name: string; sku: string; unit: string }, type: string, change: Value, before: Value, after: Value, pieces?: number | null): string {
  const label = inventoryMovementLabel(type);
  if (before === null || before === undefined) return `${productName(product)} · ${label} ${amount(after, product.unit)}${pieces === null || pieces === undefined ? '' : `, ${piecesText(pieces)}`}`;
  const delta = Number(change?.toString() ?? 0);
  const signed = delta < 0 ? `−${amount(-delta, product.unit)}` : `+${amount(delta, product.unit)}`;
  return `${productName(product)} · ${label} ${signed}${pieces ? `, ${pieces < 0 ? '−' : '+'}${piecesText(Math.abs(pieces))}` : ''} · stock ${quantity(before)} → ${amount(after, product.unit)}`;
}

export const PRODUCT_FIELDS: Record<string, string> = {
  name: 'name', sku: 'SKU', barcode: 'barcode', category: 'category', subcategory: 'subcategory', unit: 'unit', piecesPerUnit: 'pieces per unit',
  purchasePrice: 'purchase price', sellingPrice: 'selling price', minimumStock: 'minimum stock', gstRate: 'GST rate',
  finishId: 'finish', section: 'section', usesFinishRate: 'finish rate', hsnCode: 'HSN code', sellingOptions: 'selling options', status: 'status', images: 'photos', imageOriginal: 'photo',
};
export const PARTY_FIELDS: Record<string, string> = {
  name: 'name', contactName: 'contact name', phone: 'phone', email: 'email', address: 'address', gstin: 'GSTIN',
  status: 'status', categories: 'categories', productIds: 'products', imageOriginal: 'photo',
};
export const BILL_FIELDS: Record<string, string> = { invoiceNumber: 'reference', saleDate: 'date', purchaseDate: 'date', note: 'note' };
export const SETTINGS_FIELDS: Record<string, string> = {
  name: 'name', email: 'email', phone: 'phone', address: 'address', invoicePrefix: 'invoice prefix',
  purchasePrefix: 'purchase prefix', gstin: 'GSTIN', stateCode: 'state',
};

const methods: Record<string, string> = { CASH: 'cash', UPI: 'UPI', CARD: 'card', BANK_TRANSFER: 'bank transfer', OTHER: 'other' };
export const paymentMethod = (method: string) => methods[method] ?? method.toLowerCase();
