import { aluminiumNameKey, bundlesKg, feetError, feetText, pieceCountError, pieceLengthError, SECTION_NAME_MAX } from './aluminium.js';
import { GSTIN_RULE_MESSAGE, isValidGstin, normalizeGstin } from './gstin.js';
import { isValidPhone } from './utils/phone.js';

/** Bulk import from a spreadsheet: column layouts and row mapping shared by the web panel and the API. */
export type ImportType = 'products' | 'sales' | 'purchases' | 'aluminium-sections' | 'aluminium-sales' | 'aluminium-purchases';
export const IMPORT_TYPES: readonly ImportType[] = ['products', 'sales', 'purchases', 'aluminium-sections', 'aluminium-sales', 'aluminium-purchases'];
/** Aluminium is weighed per finish and its sections are only named, so its sections, sales and purchases have files of their own. */
export type BillImportType = Exclude<ImportType, 'products' | 'aluminium-sections'>;
const isSaleType = (type: ImportType) => type === 'sales' || type === 'aluminium-sales';
const isAluminiumBill = (type: ImportType) => type === 'aluminium-sales' || type === 'aluminium-purchases';

/** Most records one import request carries; the web panel sends bigger files in chunks. */
export const IMPORT_MAX_PRODUCTS = 1000;
export const IMPORT_MAX_BILLS = 300;
/** Most lines in one imported bill. */
export const IMPORT_MAX_BILL_LINES = 200;

export type ImportColumn = { key: string; label: string; aliases: string[]; required?: boolean; example: string; hint?: string };

const col = (key: string, label: string, example: string, aliases: string[] = [], extra: Partial<ImportColumn> = {}): ImportColumn => ({ key, label, example, aliases, ...extra });

const billColumns = (party: 'Customer' | 'Supplier', partyRequired: boolean, lineColumns: ImportColumn[]): ImportColumn[] => [
  col('billRef', 'Bill ref', 'INV-001', ['bill', 'bill no', 'bill number', 'invoice', 'invoice no', 'invoice number', 'reference', 'ref'], { required: true, hint: 'Rows with the same bill ref become one bill.' }),
  col('date', 'Date', '15/01/2026', ['bill date', 'invoice date', party === 'Customer' ? 'sale date' : 'purchase date'], { required: true, hint: 'dd/mm/yyyy or yyyy-mm-dd.' }),
  col('party', party, party === 'Customer' ? 'Ravi Traders' : 'Sharma Wholesale', [party === 'Customer' ? 'customer name' : 'supplier name', party === 'Customer' ? 'party' : 'vendor', 'party name'], { required: partyRequired, hint: party === 'Customer' ? 'Blank: walk-in customer. A new name is added as a customer.' : 'A new name is added as a supplier.' }),
  col('partyPhone', `${party} phone`, '9876543210', [party === 'Customer' ? 'customer mobile' : 'supplier mobile', 'phone', 'mobile'], { hint: '7 to 15 digits. Tells two people with the same name apart.' }),
  col('partyAddress', `${party} address`, '', [party === 'Customer' ? 'customer addr' : 'supplier addr', 'address'], { hint: `Saved only when this ${party.toLowerCase()} is new.` }),
  col('partyGstin', `${party} GSTIN`, '', ['gstin', 'gst no', 'gst number', party === 'Customer' ? 'customer gst' : 'supplier gst'], { hint: `15 characters. Saved only when this ${party.toLowerCase()} is new.` }),
  col('partyEmail', `${party} email`, '', ['email', 'e-mail', 'mail'], { hint: `Saved only when this ${party.toLowerCase()} is new.` }),
  ...lineColumns,
  col('paymentMethod', 'Payment method', 'Cash', ['payment', 'payment mode', 'mode'], { hint: 'Cash, UPI, Card, Bank transfer or Other.' }),
  col('amountPaid', 'Amount paid', '', ['paid', 'paid amount'], { hint: 'Blank: paid in full. 0: fully on credit.' }),
  col('dueDate', 'Due date', '', ['due', 'due on', 'payment due', 'credit till'], { hint: 'For a bill not paid in full: dd/mm/yyyy or yyyy-mm-dd, on or after the bill date.' }),
  ...(party === 'Customer' ? [col('discount', 'Discount', '', ['bill discount'], { hint: 'Rupees, or a percentage like 10%.' })] : []),
  col('chargeGst', 'Charge GST', 'Yes', ['gst', 'with gst'], { hint: party === 'Customer' ? 'Yes or No. Blank: Yes when the shop has a GSTIN.' : 'Whether the supplier charged GST: Yes or No. Blank: Yes.' }),
  col('note', 'Note', '', ['notes', 'remarks', 'remark'], { hint: 'Up to 500 characters. Printed on the bill.' }),
];

/** An ordinary line: one product by its SKU. */
const productLine = (priceLabel: string, price: string): ImportColumn[] => [
  col('sku', 'SKU', 'RICE-001', ['item code', 'product code', 'code'], { required: true, hint: 'Must match a product that already has stock set up. Aluminium has its own file.' }),
  col('quantity', 'Quantity', '2', ['qty'], { required: true, hint: 'More than 0, up to 3 decimals. In the unit the product is stocked in.' }),
  col('price', priceLabel, price, ['price', 'rate', 'unit price'], { hint: "Before GST. Blank: the product's price." }),
];
/** An aluminium line: one row per section; the rows of one finish are weighed together and make one line. */
const aluminiumLine = (buying: boolean): ImportColumn[] => [
  col('finish', 'Finish', 'Silver', ['aluminium finish', 'colour', 'color'], { required: true, hint: 'A finish on your Aluminium page, e.g. Silver. Rows of one bill with the same finish make one line.' }),
  ...(buying ? [col('bundle', 'Bundle', '1', ['bundle no', 'bundle number', 'bundle name', 'lot'], { hint: 'When the supplier weighed each bundle: its number or name. Rows with the same bundle are in one bundle, and the same section may be in several. Blank: the finish was weighed as one. Fill it on every row of a finish or on none.' })] : []),
  col('kg', 'Total kg', '82.5', ['kg', 'weight', 'quantity', 'qty', 'total weight', ...(buying ? ['bundle kg', 'bundle weight'] : [])], { hint: buying ? 'The weight, on the first row of each bundle; the bundles of a finish are added up. Without bundles: on the first row of each finish, the weight of all its sections together. Leave it empty on the other rows.' : 'Needed on the first row of each finish: the weight of all its sections together. Leave it empty on the other rows.' }),
  col('price', 'Rate per kg', buying ? '240.00' : '285.00', ['rate', 'price', buying ? 'purchase price' : 'selling price'], { hint: `Before GST, on the first row of each finish. Blank: ${buying ? 'the purchase price saved for the finish' : "the finish's rate"}.` }),
  col('section', 'Section', '3 Track Top', ['section name', 'profile'], { required: true, hint: 'The profile name as on your Aluminium page. Add new sections with the sections file first.' }),
  col('pieces', 'Pieces', '12', ['pcs', 'full pieces'], { hint: 'Number of full lengths. Whole number.' }),
  col('feet', 'Cut feet', '', ['feet', 'ft', 'cut ft'], { hint: 'Cut length in feet beside the full pieces, e.g. 5.5.' }),
  ...(buying ? [col('lengthFeet', 'Length (ft)', '16', ['length', 'full length', 'length ft', 'piece length', 'full length (ft)'], { hint: "Full length of one piece in feet on this bill. Blank: the section's own length." })] : []),
];

export const IMPORT_COLUMNS: Record<ImportType, ImportColumn[]> = {
  products: [
    col('name', 'Name', 'Basmati rice 1kg', ['product', 'product name', 'item', 'item name'], { required: true, hint: 'Up to 160 characters.' }),
    col('sku', 'SKU', 'RICE-001', ['item code', 'product code', 'code'], { required: true, hint: 'Letters, digits, dot, dash or underscore.' }),
    col('unit', 'Unit', 'Piece', ['uom'], { required: true, hint: 'Piece, Kg, Gram, Litre, Millilitre, Metre, Square foot, Foot, Pack, Box, Dozen or Other.' }),
    col('purchasePrice', 'Purchase price', '45.00', ['cost', 'cost price', 'buying price'], { required: true, hint: 'What you pay for one unit, before GST. Up to 2 decimals; 0 is allowed.' }),
    col('sellingPrice', 'Selling price', '55.00', ['sale price', 'mrp', 'price', 'rate'], { required: true, hint: 'What you charge for one unit, before GST. Up to 2 decimals.' }),
    col('minimumStock', 'Minimum stock', '5', ['min stock', 'reorder level', 'low stock'], { hint: 'Low-stock alert level. Blank: 0.' }),
    col('barcode', 'Barcode', '', ['ean', 'upc'], { hint: 'Up to 100 characters. No two products may share one.' }),
    col('category', 'Category', 'Grocery', ['group'], { hint: 'Any name, e.g. Glass or Hardware. Up to 100 characters.' }),
    col('subcategory', 'Subcategory', '', ['sub category', 'sub-category'], { hint: 'The kind within the category, e.g. One way under Glass. Needs a category.' }),
    col('gstRate', 'GST rate', '5', ['gst', 'gst %', 'tax rate', 'tax'], { hint: 'A percentage from 0 to 100, without the % sign. Blank: 0.' }),
    col('hsnCode', 'HSN code', '1006', ['hsn', 'hsn/sac'], { hint: '4, 6 or 8 digits.' }),
    col('piecesPerUnit', 'Pieces per unit', '', ['pieces per box', 'pack size'], { hint: 'For Box or Pack: pieces in one.' }),
    col('openingStock', 'Opening stock', '20', ['stock', 'quantity', 'qty', 'current stock'], { hint: 'Blank: set stock up later.' }),
  ],
  sales: billColumns('Customer', false, productLine('Selling price', '55.00')),
  purchases: billColumns('Supplier', true, productLine('Purchase price', '45.00')),
  'aluminium-sections': [
    col('section', 'Section', '3 Track Top', ['section name', 'profile', 'name'], { required: true, hint: 'The profile name, up to 80 characters. One row for each finish it comes in.' }),
    col('finish', 'Finish', 'Silver', ['aluminium finish', 'colour', 'color'], { required: true, hint: 'A finish already on your Aluminium page, e.g. Silver, Color or Wooden.' }),
    col('lengthFeet', 'Length (ft)', '16', ['length', 'full length', 'length ft', 'piece length', 'full length (ft)'], { hint: 'Full length of one piece in feet. Blank: 16.' }),
    col('openingPieces', 'Opening pieces', '40', ['pieces', 'pcs', 'opening pcs'], { hint: 'Full pieces in stock now. Whole number. Blank: 0.' }),
    col('openingFeet', 'Opening cut feet', '', ['cut feet', 'feet', 'opening feet'], { hint: 'Cut lengths in stock beside the full pieces, in feet. Blank: 0. The weight in kg is entered per finish on the Aluminium page.' }),
  ],
  'aluminium-sales': billColumns('Customer', false, aluminiumLine(false)),
  'aluminium-purchases': billColumns('Supplier', true, aluminiumLine(true)),
};

export type ImportError = { row: number; column?: string; message: string };

export type ProductImportRecord = {
  row: number;
  name: string;
  sku: string;
  unit: string;
  purchasePrice: string;
  sellingPrice: string;
  minimumStock: string;
  barcode?: string;
  category?: string;
  subcategory?: string;
  gstRate?: string;
  hsnCode?: string;
  piecesPerUnit?: number;
  openingStock?: string;
};

/** A row of the aluminium sections file: one section in one finish. */
export type SectionImportRecord = { row: number; section: string; finish: string; lengthFeet?: string; openingPieces?: number; openingFeet?: string };

/** A section named under an aluminium line, by its name. */
export type BillImportSection = { row: number; section: string; pieces?: number; feet?: string; lengthFeet?: string };
/** A bundle under an aluminium purchase line; `row` is its first row. */
export type BillImportBundle = { row: number; name: string; kg: string; sections: BillImportSection[] };
/** A line has either a SKU, or a finish (by name) with its sections, loose or in bundles; an aluminium quantity is the total kg. */
export type BillImportLine = { row: number; sku?: string; finish?: string; quantity: string; price?: string; sections?: BillImportSection[]; bundles?: BillImportBundle[] };
export type ImportPaymentMethod = 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER' | 'OTHER';
export type BillImportRecord = {
  rows: number[];
  billRef: string;
  /** yyyy-mm-dd */
  date: string;
  party?: string;
  partyPhone?: string;
  /** Saved with the customer or supplier only when the import adds them. */
  partyAddress?: string;
  partyGstin?: string;
  partyEmail?: string;
  /** yyyy-mm-dd, on or after the date. */
  dueDate?: string;
  paymentMethod?: ImportPaymentMethod;
  /** Blank means paid in full. */
  amountPaid?: string;
  discountAmount?: string;
  discountPercent?: string;
  chargeGst?: boolean;
  note?: string;
  lines: BillImportLine[];
};

export type ImportRecord = ProductImportRecord | SectionImportRecord | BillImportRecord;
export type ImportMapResult<T extends ImportType> = {
  records: T extends 'products' ? ProductImportRecord[] : T extends 'aluminium-sections' ? SectionImportRecord[] : BillImportRecord[];
  errors: ImportError[];
  /** Data rows read, blank rows left out. */
  rowCount: number;
};

/** The outcome of one imported record, as the API reports it. */
export type ImportRecordResult = {
  rows: number[];
  status: 'ok' | 'created' | 'exists' | 'error';
  id?: string;
  label?: string;
  message?: string;
};
export type ImportResponse = { dryRun: boolean; results: ImportRecordResult[] };

/** What the template adds to the header of a column that may be left empty. */
export const IMPORT_OPTIONAL_MARK = '(optional)';
/** A column's header as the template writes it: required columns plain, the others marked optional. */
export const importHeaderLabel = (column: ImportColumn) => (column.required ? column.label : `${column.label} ${IMPORT_OPTIONAL_MARK}`);
// "Category (optional)" and "Name (required)" read as "Category" and "Name".
const normalizeHeader = (value: string) => value.toLowerCase().replace(/\(\s*(?:optional|required)\s*\)/g, ' ').replace(/[^a-z0-9%/]+/g, ' ').trim();

/** Maps each sheet header to a column key; unknown headers are ignored. */
export function importHeaderMap(type: ImportType, headers: string[]): Record<string, string> {
  const lookup = new Map<string, string>();
  for (const column of IMPORT_COLUMNS[type]) {
    for (const name of [column.key, column.label, ...column.aliases]) {
      const key = normalizeHeader(name);
      if (!lookup.has(key)) lookup.set(key, column.key);
    }
  }
  const map: Record<string, string> = {};
  const taken = new Set<string>();
  for (const header of headers) {
    const key = lookup.get(normalizeHeader(header));
    if (key && !taken.has(key)) {
      map[header] = key;
      taken.add(key);
    }
  }
  return map;
}

/** Required columns missing from a sheet's headers, by label. */
export function missingImportColumns(type: ImportType, headers: string[]): string[] {
  const found = new Set(Object.values(importHeaderMap(type, headers)));
  return IMPORT_COLUMNS[type].filter((c) => c.required && !found.has(c.key)).map((c) => c.label);
}

const text = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : formatDate(value.getFullYear(), value.getMonth() + 1, value.getDate());
  return String(value).trim();
};

function formatDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function validDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return formatDate(year, month, day);
}

/** A sheet date as yyyy-mm-dd: dd/mm/yyyy (Indian order), yyyy-mm-dd, or an Excel serial number. */
export function parseImportDate(value: unknown): string | null {
  if (value instanceof Date) return text(value) || null;
  if (typeof value === 'number') return excelSerialDate(value);
  const raw = text(value);
  if (!raw) return null;
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(raw);
  if (match) return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(raw);
  if (match) {
    const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
    return validDate(year, Number(match[2]), Number(match[1]));
  }
  match = /^(\d{1,2})[- ]([A-Za-z]{3,9})[- ,]+(\d{4})$/.exec(raw);
  if (match) {
    const month = MONTHS.indexOf(match[2].slice(0, 3).toLowerCase()) + 1;
    return month ? validDate(Number(match[3]), month, Number(match[1])) : null;
  }
  if (/^\d{5}(?:\.\d+)?$/.test(raw)) return excelSerialDate(Number(raw));
  return null;
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function excelSerialDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  // Excel day 25569 is 1970-01-01 (its 1900 leap-year bug is already counted in).
  const date = new Date(Math.round((Math.floor(serial) - 25569) * 86400000));
  return validDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

const UNIT_NAMES: Record<string, string> = {
  piece: 'PIECE', pieces: 'PIECE', pcs: 'PIECE', pc: 'PIECE', nos: 'PIECE', no: 'PIECE', unit: 'PIECE', units: 'PIECE', each: 'PIECE',
  kg: 'KG', kgs: 'KG', kilo: 'KG', kilogram: 'KG', kilograms: 'KG',
  g: 'GRAM', gm: 'GRAM', gms: 'GRAM', gram: 'GRAM', grams: 'GRAM',
  l: 'LITRE', ltr: 'LITRE', ltrs: 'LITRE', litre: 'LITRE', litres: 'LITRE', liter: 'LITRE', liters: 'LITRE',
  ml: 'MILLILITRE', millilitre: 'MILLILITRE', millilitres: 'MILLILITRE', milliliter: 'MILLILITRE', milliliters: 'MILLILITRE',
  m: 'METRE', mtr: 'METRE', mtrs: 'METRE', metre: 'METRE', metres: 'METRE', meter: 'METRE', meters: 'METRE',
  sqft: 'SQUARE_FOOT', 'sq ft': 'SQUARE_FOOT', 'square foot': 'SQUARE_FOOT', 'square feet': 'SQUARE_FOOT', square_foot: 'SQUARE_FOOT',
  ft: 'FOOT', foot: 'FOOT', feet: 'FOOT',
  pack: 'PACK', packs: 'PACK', pkt: 'PACK', packet: 'PACK', packets: 'PACK',
  box: 'BOX', boxes: 'BOX', bx: 'BOX',
  dozen: 'DOZEN', dozens: 'DOZEN', dz: 'DOZEN', doz: 'DOZEN',
  other: 'OTHER',
};
/** A unit as the API stores it, from a code ("KG") or a common name ("kgs", "Litre"). */
export function parseImportUnit(value: unknown): string | null {
  const raw = text(value).toLowerCase().replace(/\.$/, '').replace(/\s+/g, ' ');
  return UNIT_NAMES[raw] ?? UNIT_NAMES[raw.replace(/_/g, ' ')] ?? null;
}

const PAYMENT_NAMES: Record<string, ImportPaymentMethod> = {
  cash: 'CASH',
  upi: 'UPI', gpay: 'UPI', 'google pay': 'UPI', phonepe: 'UPI', paytm: 'UPI', bhim: 'UPI',
  card: 'CARD', 'debit card': 'CARD', 'credit card': 'CARD', pos: 'CARD',
  bank: 'BANK_TRANSFER', 'bank transfer': 'BANK_TRANSFER', bank_transfer: 'BANK_TRANSFER', neft: 'BANK_TRANSFER', rtgs: 'BANK_TRANSFER', imps: 'BANK_TRANSFER', transfer: 'BANK_TRANSFER',
  other: 'OTHER', cheque: 'OTHER', check: 'OTHER',
};
export function parseImportPaymentMethod(value: unknown): ImportPaymentMethod | null {
  return PAYMENT_NAMES[text(value).toLowerCase().replace(/\s+/g, ' ')] ?? null;
}

export function parseImportBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  const raw = text(value).toLowerCase();
  if (['yes', 'y', 'true', '1'].includes(raw)) return true;
  if (['no', 'n', 'false', '0'].includes(raw)) return false;
  return null;
}

/** A non-negative decimal as a plain string with at most `places` decimals; null when not one. */
export function parseImportDecimal(value: unknown, places: number): string | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    const rounded = Number(value.toFixed(places));
    return Math.abs(rounded - value) < 1e-9 ? trimDecimal(rounded.toFixed(places)) : null;
  }
  const raw = text(value).replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  if (!/^\d+(?:\.\d+)?$|^\.\d+$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  if (trimmed.length > places) return null;
  const digits = (whole || '0').replace(/^0+(?=\d)/, '');
  return trimmed ? `${digits}.${trimmed}` : digits;
}
const trimDecimal = (value: string) => (value.includes('.') ? value.replace(/\.?0+$/, '') : value);

type Cells = Record<string, unknown>;
type RowReader = {
  row: number;
  get(key: string): string;
  raw(key: string): unknown;
  error(column: string, message: string): void;
};

function readers(type: ImportType, rows: Cells[], firstRow: number, errors: ImportError[]): RowReader[] {
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const map = importHeaderMap(type, headers);
  const labels = Object.fromEntries(IMPORT_COLUMNS[type].map((c) => [c.key, c.label]));
  const out: RowReader[] = [];
  rows.forEach((cells, index) => {
    const values: Record<string, unknown> = {};
    for (const [header, value] of Object.entries(cells)) if (map[header]) values[map[header]] = value;
    if (Object.values(values).every((v) => text(v) === '')) return;
    const row = firstRow + index;
    out.push({
      row,
      get: (key) => text(values[key]),
      raw: (key) => values[key],
      error: (column, message) => errors.push({ row, column: labels[column] ?? column, message }),
    });
  });
  return out;
}

const PRICE = /^\d{1,10}(?:\.\d{1,2})?$/;
const QUANTITY = /^\d{1,9}(?:\.\d{1,3})?$/;
const SKU = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function mapProducts(rows: Cells[], firstRow: number) {
  const errors: ImportError[] = [];
  const records: ProductImportRecord[] = [];
  const seenSku = new Map<string, number>();
  const seenBarcode = new Map<string, number>();
  const read = readers('products', rows, firstRow, errors);
  for (const r of read) {
    const before = errors.length;
    const need = (key: string, label: string) => {
      const value = r.get(key);
      if (!value) r.error(key, `${label} is required.`);
      return value;
    };
    const name = need('name', 'Name');
    if (name.length > 160) r.error('name', 'Name can be at most 160 characters.');
    const sku = need('sku', 'SKU');
    if (sku && (!SKU.test(sku) || sku.length > 64)) r.error('sku', 'SKU can have letters, digits, dot, dash and underscore (64 at most), starting with a letter or digit.');
    const unitText = need('unit', 'Unit');
    const unit = unitText ? parseImportUnit(unitText) : null;
    if (unitText && !unit) r.error('unit', `Unknown unit "${unitText}".`);
    const price = (key: string, label: string, required: boolean) => {
      const value = r.get(key);
      if (!value) {
        if (required) r.error(key, `${label} is required.`);
        return undefined;
      }
      const parsed = parseImportDecimal(r.raw(key), 2);
      if (parsed === null || !PRICE.test(parsed)) r.error(key, `${label} must be an amount with at most 2 decimals.`);
      return parsed ?? undefined;
    };
    const purchasePrice = price('purchasePrice', 'Purchase price', true);
    const sellingPrice = price('sellingPrice', 'Selling price', true);
    const quantity = (key: string, label: string) => {
      if (!r.get(key)) return undefined;
      const parsed = parseImportDecimal(r.raw(key), 3);
      if (parsed === null || !QUANTITY.test(parsed)) r.error(key, `${label} must be a number with at most 3 decimals.`);
      return parsed ?? undefined;
    };
    const minimumStock = quantity('minimumStock', 'Minimum stock') ?? '0';
    const openingStock = quantity('openingStock', 'Opening stock');
    const barcode = r.get('barcode') || undefined;
    if (barcode && barcode.length > 100) r.error('barcode', 'Barcode can be at most 100 characters.');
    const category = r.get('category') || undefined;
    if (category && category.length > 100) r.error('category', 'Category can be at most 100 characters.');
    const subcategory = r.get('subcategory') || undefined;
    if (subcategory && subcategory.length > 100) r.error('subcategory', 'Subcategory can be at most 100 characters.');
    if (subcategory && !category) r.error('subcategory', 'Give the category this subcategory belongs to.');
    let gstRate: string | undefined;
    if (r.get('gstRate')) {
      gstRate = parseImportDecimal(r.get('gstRate').replace(/%$/, ''), 2) ?? undefined;
      if (gstRate === undefined || Number(gstRate) > 100) r.error('gstRate', 'GST rate must be a percentage from 0 to 100.');
    }
    const hsnCode = r.get('hsnCode') || undefined;
    if (hsnCode && !/^(?:\d{4}|\d{6}|\d{8})$/.test(hsnCode)) r.error('hsnCode', 'HSN code must be 4, 6 or 8 digits.');
    let piecesPerUnit: number | undefined;
    if (r.get('piecesPerUnit')) {
      piecesPerUnit = Number(r.get('piecesPerUnit'));
      if (!Number.isInteger(piecesPerUnit) || piecesPerUnit < 1 || piecesPerUnit > 100000) r.error('piecesPerUnit', 'Pieces per unit must be a whole number from 1 to 100000.');
    }
    if (sku) {
      const key = sku.toUpperCase();
      const first = seenSku.get(key);
      if (first !== undefined) r.error('sku', `SKU ${key} is also on row ${first}.`);
      else seenSku.set(key, r.row);
    }
    if (barcode) {
      const first = seenBarcode.get(barcode);
      if (first !== undefined) r.error('barcode', `Barcode ${barcode} is also on row ${first}.`);
      else seenBarcode.set(barcode, r.row);
    }
    if (errors.length > before) continue;
    records.push({
      row: r.row,
      name,
      sku: sku.toUpperCase(),
      unit: unit!,
      purchasePrice: purchasePrice!,
      sellingPrice: sellingPrice!,
      minimumStock,
      ...(barcode ? { barcode } : {}),
      ...(category ? { category } : {}),
      ...(subcategory ? { subcategory } : {}),
      ...(gstRate !== undefined ? { gstRate } : {}),
      ...(hsnCode ? { hsnCode } : {}),
      ...(piecesPerUnit !== undefined ? { piecesPerUnit } : {}),
      ...(openingStock !== undefined ? { openingStock } : {}),
    });
  }
  return { records, errors, rowCount: read.length };
}

/** Pieces, cut feet and full length of a section row, checked. */
function readSectionSizes(r: RowReader, keys: { pieces: string; feet: string }) {
  const pieces = r.get(keys.pieces);
  const feet = r.get(keys.feet) ? parseImportDecimal(r.raw(keys.feet), 2) : null;
  const length = r.get('lengthFeet') ? parseImportDecimal(r.get('lengthFeet').replace(/\s*(?:ft|feet)\.?$/i, ''), 2) : null;
  if (pieceCountError(pieces, true)) r.error(keys.pieces, 'Pieces must be a whole number.');
  if (r.get(keys.feet) && (feet === null || feetError(feet))) r.error(keys.feet, 'Feet must be a number with at most 2 decimals.');
  if (r.get('lengthFeet') && (length === null || pieceLengthError(length))) r.error('lengthFeet', pieceLengthError(length ?? 'x'));
  return { ...(pieces ? { pieces: Number(pieces) } : {}), ...(feet !== null ? { feet } : {}), ...(length !== null ? { lengthFeet: feetText(length) } : {}) };
}
/** A section and its finish, both needed. */
function readSectionName(r: RowReader) {
  const section = r.get('section');
  const finish = r.get('finish');
  if (!section) r.error('section', 'Section is required.');
  else if (section.length > SECTION_NAME_MAX) r.error('section', `Section can be at most ${SECTION_NAME_MAX} characters.`);
  if (!finish) r.error('finish', 'Finish is required.');
  return { section, finish };
}

function mapSections(rows: Cells[], firstRow: number) {
  const errors: ImportError[] = [];
  const records: SectionImportRecord[] = [];
  const seen = new Map<string, number>();
  const read = readers('aluminium-sections', rows, firstRow, errors);
  for (const r of read) {
    const before = errors.length;
    const { section, finish } = readSectionName(r);
    const { pieces, feet, lengthFeet } = readSectionSizes(r, { pieces: 'openingPieces', feet: 'openingFeet' });
    if (section && finish) {
      const key = `${aluminiumNameKey(finish)}|${aluminiumNameKey(section)}`;
      const first = seen.get(key);
      if (first !== undefined) r.error('section', `${section} in ${finish} is also on row ${first}.`);
      else seen.set(key, r.row);
    }
    if (errors.length > before) continue;
    records.push({ row: r.row, section, finish, ...(lengthFeet ? { lengthFeet } : {}), ...(pieces !== undefined ? { openingPieces: pieces } : {}), ...(feet !== undefined ? { openingFeet: feet } : {}) });
  }
  return { records, errors, rowCount: read.length };
}

const BILL_FIELDS = ['date', 'party', 'partyPhone', 'partyAddress', 'partyGstin', 'partyEmail', 'paymentMethod', 'amountPaid', 'dueDate', 'discount', 'chargeGst', 'note'] as const;

const readPrice = (r: RowReader, label: string) => {
  if (!r.get('price')) return undefined;
  const parsed = parseImportDecimal(r.raw('price'), 2);
  if (parsed === null || !PRICE.test(parsed)) r.error('price', `${label} must be an amount with at most 2 decimals.`);
  return parsed ?? undefined;
};

/** Adds an ordinary row to its bill; the same SKU at the same price adds up. */
function readProductLine(r: RowReader, bill: BillImportRecord | undefined, clean: () => boolean) {
  const sku = r.get('sku').toUpperCase();
  if (!sku) r.error('sku', 'SKU is required.');
  const quantityText = r.get('quantity');
  const quantity = quantityText ? parseImportDecimal(r.raw('quantity'), 3) : null;
  if (!quantityText) r.error('quantity', 'Quantity is required.');
  else if (quantity === null || !QUANTITY.test(quantity) || Number(quantity) === 0) r.error('quantity', 'Quantity must be more than 0, with at most 3 decimals.');
  const price = readPrice(r, 'Price');
  if (!bill || !quantity || !clean()) return;
  const same = bill.lines.find((line) => line.sku === sku);
  if (same && same.price !== price) r.error('sku', `SKU ${sku} is already on row ${same.row} of bill ${bill.billRef} at another price.`);
  else if (same) same.quantity = trimDecimal((Number(same.quantity) + Number(quantity)).toFixed(3));
  else bill.lines.push({ row: r.row, sku, quantity, ...(price !== undefined ? { price } : {}) });
}

/** Adds an aluminium row to its bill: the first row of a finish opens its line with the rate, the first row of a finish or of each of its bundles has the weight, every row names a section. */
function readAluminiumLine(r: RowReader, bill: BillImportRecord | undefined, clean: () => boolean) {
  const { section, finish } = readSectionName(r);
  const line = finish ? bill?.lines.find((entry) => aluminiumNameKey(entry.finish ?? '') === aluminiumNameKey(finish)) : undefined;
  const name = r.get('bundle');
  const bundle = name ? line?.bundles?.find((entry) => aluminiumNameKey(entry.name) === aluminiumNameKey(name)) : undefined;
  const weighed = name ? bundle : line;
  const what = name ? `bundle ${name} of ${finish}` : finish;
  if (name.length > 40) r.error('bundle', 'Bundle can be at most 40 characters.');
  if (line && !name !== !line.bundles) r.error('bundle', `Fill Bundle on every row of ${finish} in this bill, or on none.`);
  const kg = r.get('kg') ? parseImportDecimal(r.get('kg').replace(/\s*kgs?\.?$/i, ''), 3) : null;
  if (r.get('kg') && (kg === null || !QUANTITY.test(kg) || Number(kg) === 0)) r.error('kg', 'Total kg must be more than 0, with at most 3 decimals.');
  else if (!r.get('kg') && finish && !weighed) r.error('kg', name ? `Enter the kg of ${what} on its first row.` : `Enter the total kg of ${finish} on its first row of the bill.`);
  const price = readPrice(r, 'Rate');
  const sizes = readSectionSizes(r, { pieces: 'pieces', feet: 'feet' });
  if (line) {
    if (weighed && kg !== null && kg !== (bundle ? bundle.kg : line.quantity)) r.error('kg', `The kg of ${what} is already on row ${weighed.row}. Enter the total there and leave this empty.`);
    if (price !== undefined && price !== line.price) r.error('price', `The rate of ${finish} is already set on row ${line.row}. Leave this empty.`);
    const twice = weighed?.sections?.find((entry) => aluminiumNameKey(entry.section) === aluminiumNameKey(section));
    if (section && twice) r.error('section', `${section} in ${what} is already on row ${twice.row} of this bill.`);
  }
  if (!bill || !clean()) return;
  const named: BillImportSection = { row: r.row, section, ...sizes };
  if (weighed) weighed.sections!.push(named);
  else if (line) {
    line.bundles!.push({ row: r.row, name, kg: kg!, sections: [named] });
    line.quantity = bundlesKg(line.bundles!);
  } else bill.lines.push({ row: r.row, finish, quantity: kg!, ...(price !== undefined ? { price } : {}), ...(name ? { bundles: [{ row: r.row, name, kg: kg!, sections: [named] }] } : { sections: [named] }) });
}

function mapBills(type: BillImportType, rows: Cells[], firstRow: number) {
  const errors: ImportError[] = [];
  const read = readers(type, rows, firstRow, errors);
  type Draft = { record: BillImportRecord; values: Record<string, string>; firstRow: number; failed: boolean };
  const bills = new Map<string, Draft>();
  const order: Draft[] = [];

  for (const r of read) {
    const before = errors.length;
    const billRef = r.get('billRef');
    if (!billRef) r.error('billRef', 'Bill ref is required.');
    else if (billRef.length > 80) r.error('billRef', 'Bill ref can be at most 80 characters.');
    const key = billRef.toLowerCase();
    let draft = billRef ? bills.get(key) : undefined;

    if (!draft) {
      const values: Record<string, string> = {};
      for (const field of BILL_FIELDS) values[field] = r.get(field);
      const record: BillImportRecord = { rows: [], billRef, date: '', lines: [] };
      const date = parseImportDate(r.raw('date'));
      if (!values.date) r.error('date', 'Date is required.');
      else if (!date) r.error('date', `"${values.date}" is not a date. Use dd/mm/yyyy or yyyy-mm-dd.`);
      else record.date = date;
      if (values.party) {
        if (values.party.length > 160) r.error('party', 'Name can be at most 160 characters.');
        record.party = values.party;
      } else if (!isSaleType(type)) r.error('party', 'Supplier is required.');
      if (values.partyPhone) {
        if (!isValidPhone(values.partyPhone)) r.error('partyPhone', 'Enter a valid phone number: 7 to 15 digits.');
        record.partyPhone = values.partyPhone;
      }
      const partyNoun = isSaleType(type) ? 'customer' : 'supplier';
      for (const field of ['partyAddress', 'partyGstin', 'partyEmail'] as const) {
        if (values[field] && !values.party) r.error(field, `Enter the ${partyNoun} these details belong to.`);
      }
      if (values.partyAddress) {
        if (values.partyAddress.length > 300) r.error('partyAddress', 'Address can be at most 300 characters.');
        record.partyAddress = values.partyAddress;
      }
      if (values.partyGstin) {
        const gstin = normalizeGstin(values.partyGstin);
        if (!isValidGstin(gstin)) r.error('partyGstin', GSTIN_RULE_MESSAGE);
        else record.partyGstin = gstin;
      }
      if (values.partyEmail) {
        if (values.partyEmail.length > 160 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values.partyEmail)) r.error('partyEmail', 'Enter a valid email address.');
        else record.partyEmail = values.partyEmail;
      }
      if (values.dueDate) {
        const due = parseImportDate(r.raw('dueDate'));
        if (!due) r.error('dueDate', `"${values.dueDate}" is not a date. Use dd/mm/yyyy or yyyy-mm-dd.`);
        else if (record.date && due < record.date) r.error('dueDate', 'Due date cannot be before the bill date.');
        else record.dueDate = due;
      }
      if (values.paymentMethod) {
        const method = parseImportPaymentMethod(values.paymentMethod);
        if (!method) r.error('paymentMethod', `Unknown payment method "${values.paymentMethod}". Use Cash, UPI, Card, Bank transfer or Other.`);
        else record.paymentMethod = method;
      }
      if (values.amountPaid) {
        const paid = parseImportDecimal(r.raw('amountPaid'), 2);
        if (paid === null || !/^\d{1,12}(?:\.\d{1,2})?$/.test(paid)) r.error('amountPaid', 'Amount paid must be an amount with at most 2 decimals.');
        else record.amountPaid = paid;
      }
      if (values.discount) {
        const percent = values.discount.endsWith('%');
        const amount = parseImportDecimal(percent ? values.discount.slice(0, -1) : r.raw('discount'), 2);
        if (amount === null || (percent && Number(amount) > 100)) r.error('discount', 'Discount must be an amount, or a percentage like 10%.');
        else if (Number(amount) > 0) record[percent ? 'discountPercent' : 'discountAmount'] = amount;
      }
      if (values.chargeGst) {
        const gst = parseImportBoolean(values.chargeGst);
        if (gst === null) r.error('chargeGst', 'Charge GST must be Yes or No.');
        else record.chargeGst = gst;
      }
      if (values.note) {
        if (values.note.length > 500) r.error('note', 'Note can be at most 500 characters.');
        record.note = values.note;
      }
      draft = { record, values, firstRow: r.row, failed: false };
      if (billRef) {
        bills.set(key, draft);
        order.push(draft);
      }
    } else {
      for (const field of BILL_FIELDS) {
        const value = r.get(field);
        if (!value) continue;
        if (!draft.values[field]) {
          r.error(field, `Fill this on the first row of bill ${billRef} (row ${draft.firstRow}).`);
        } else if (field === 'date' ? parseImportDate(r.raw('date')) !== draft.record.date : field === 'dueDate' ? parseImportDate(r.raw('dueDate')) !== (draft.record.dueDate ?? null) : value !== draft.values[field]) {
          r.error(field, `Differs from row ${draft.firstRow} of the same bill ${billRef}.`);
        }
      }
    }

    if (isAluminiumBill(type)) readAluminiumLine(r, draft?.record, () => errors.length === before);
    else readProductLine(r, draft?.record, () => errors.length === before);
    if (draft) {
      draft.record.rows.push(r.row);
      if (errors.length > before) draft.failed = true;
    }
  }

  const records: BillImportRecord[] = [];
  for (const draft of order) {
    if (draft.record.lines.length > IMPORT_MAX_BILL_LINES) {
      errors.push({ row: draft.firstRow, column: 'Bill ref', message: `Bill ${draft.record.billRef} has more than ${IMPORT_MAX_BILL_LINES} lines.` });
      draft.failed = true;
    }
    if (draft.failed) {
      const bad = new Set(errors.map((e) => e.row));
      for (const row of draft.record.rows) if (!bad.has(row)) errors.push({ row, message: `Bill ${draft.record.billRef} is skipped: fix its other rows.` });
      continue;
    }
    records.push(draft.record);
  }
  errors.sort((a, b) => a.row - b.row);
  return { records, errors, rowCount: read.length };
}

/**
 * Turns sheet rows (header → cell, as a CSV or Excel reader gives them) into
 * import records, with an error for every cell that can't be used. A bill with
 * any bad row is left out whole. `firstRow` is the sheet row of rows[0] (row 1
 * is the header).
 */
export function mapImportRows<T extends ImportType>(type: T, rows: Cells[], firstRow = 2): ImportMapResult<T> {
  return (type === 'products' ? mapProducts(rows, firstRow) : type === 'aluminium-sections' ? mapSections(rows, firstRow) : mapBills(type as BillImportType, rows, firstRow)) as ImportMapResult<T>;
}

/** One CSV field, quoted when needed. Leading = + - @ are prefixed so a spreadsheet shows text, not a formula. */
export function csvField(value: unknown): string {
  let cell = text(value);
  if (/^[=+\-@]/.test(cell) && !/^-?\d+(?:\.\d+)?$/.test(cell)) cell = `'${cell}`;
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}
export function toCsv(rows: unknown[][]): string {
  return rows.map((row) => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}

/** What to put in a column, in one line: whether it is needed, then its format. The template shows it as a comment on the header cell. */
export const importColumnRule = (column: ImportColumn) => `${column.required ? 'Required' : 'Optional'}.${column.hint ? ` ${column.hint}` : ''}`;

/** The template as rows: a header for every column the import reads (optional ones marked so) and one example row. */
export function importTemplateRows(type: ImportType): string[][] {
  const columns = IMPORT_COLUMNS[type];
  return [columns.map(importHeaderLabel), columns.map((c) => c.example)];
}
