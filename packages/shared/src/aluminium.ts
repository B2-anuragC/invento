// Aluminium sections. A shop sells each profile section ("3 Track Top") by
// weight in several finishes (Silver, Color, Wooden). Every section and finish
// pair is its own KG product, so bills, GST and returns work as for any other
// product; a finish's kg account is the sum of its products. Stock is kept in
// weighed kg and, beside it, in pieces (lengths). Price is always kg × rate.

export const DEFAULT_ALUMINIUM_FINISHES = ['Silver', 'Color', 'Wooden'] as const;
export const ALUMINIUM_UNIT = 'KG';
export const FINISH_NAME_MAX = 40;
export const SECTION_NAME_MAX = 80;
/** The most pieces on one line or in stock (well inside a database integer). */
export const PIECE_COUNT_MAX = 10_000_000;

export type AluminiumFinishRecord = {
  id: string;
  name: string;
  /** Selling rate per kg before GST, used by every section that follows it. */
  sellingRate: string;
  sortOrder: number;
  status: 'ACTIVE' | 'INACTIVE';
  revision: number;
};

/** A finish after a change, with the sections whose price followed its new rate and their new revisions. */
export type AluminiumFinishChange = AluminiumFinishRecord & { repriced: { id: string; revision: number }[] };

type SectionLike = { finishId?: string | null };
/** Whether a product is an aluminium section, so its stock and bill lines also count pieces. */
export const isAluminiumSection = (product: SectionLike | null | undefined): boolean => !!product?.finishId;

const tidy = (value: string) => value.trim().replace(/\s+/g, ' ');
/** A section or finish name as stored: trimmed, single spaces. */
export const cleanAluminiumName = tidy;
/** Two names that differ only in case or spacing are the same section or finish. */
export const aluminiumNameKey = (value: string) => tidy(value).toLowerCase();

export function finishNameError(name: string): string {
  const value = tidy(name);
  if (!value) return 'Enter the finish name, for example Silver.';
  return value.length > FINISH_NAME_MAX ? `Keep the finish name under ${FINISH_NAME_MAX + 1} characters.` : '';
}
export function finishRateError(rate: string): string {
  return /^\d{1,10}(?:\.\d{1,2})?$/.test(rate.trim()) && Number(rate) > 0 ? '' : 'Enter the selling rate per kg, above zero, with up to two decimal places.';
}
export function sectionNameError(section: string): string {
  const value = tidy(section);
  if (!value) return 'Enter the section name, for example 3 Track Top.';
  return value.length > SECTION_NAME_MAX ? `Keep the section name under ${SECTION_NAME_MAX + 1} characters.` : '';
}

/** What makes a product unusable as an aluminium section, or ''. */
export function sectionProductError(product: { unit: string; section?: string | null; sellingOptions?: readonly unknown[] | null }): string {
  if (product.unit !== ALUMINIUM_UNIT) return 'An aluminium section is stocked in kg. Choose Kg as its unit.';
  if (product.sellingOptions?.length) return 'An aluminium section is sold by kg only. Remove its selling options first.';
  return sectionNameError(product.section ?? '');
}

/** "3 Track Top Silver": the product name of a section in a finish. */
export const sectionProductName = (section: string, finish: string) => `${tidy(section)} ${tidy(finish)}`.slice(0, 160);

/** A SKU for a section in a finish ("3-TRACK-TOP-SILVER"), numbered when it is already taken. */
export function sectionSku(section: string, finish: string, taken: ReadonlySet<string> = new Set()): string {
  const part = (value: string, max: number) => value.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
  const base = [part(section, 40) || 'SECTION', part(finish, 14) || 'FINISH'].join('-');
  let sku = base;
  for (let next = 2; taken.has(sku); next++) sku = `${base}-${next}`;
  return sku;
}

/** Checks pieces typed on a form: a whole number, 0 for a cut piece. Blank is an error unless optional. */
export function pieceCountError(value: string, optional = false): string {
  const typed = value.trim();
  if (!typed) return optional ? '' : 'Enter the pieces (0 for a cut piece).';
  return /^\d{1,8}$/.test(typed) && Number(typed) <= PIECE_COUNT_MAX ? '' : 'Enter pieces as a whole number.';
}

/** "22 pcs" */
export const piecesText = (pieces: number) => `${pieces} ${Math.abs(pieces) === 1 ? 'pc' : 'pcs'}`;
/** " (22 pcs)" to follow a kg amount on a bill, or '' when pieces were not recorded. */
export const piecesSuffix = (pieces: number | null | undefined) => (pieces === null || pieces === undefined ? '' : ` (${piecesText(pieces)})`);

export const noPieceCountMessage = (productName: string) => `${productName} has no piece count yet. Count its pieces in Adjust stock first, or enter 0 pieces.`;
export const NOT_A_SECTION_MESSAGE = 'Pieces are recorded only for aluminium sections.';

/** What is wrong with the pieces of a return line, or ''. `sold` is null when the bill did not record pieces. */
export function returnPiecesError(sold: number | null | undefined, returned: number, pieces: number): string {
  if (!Number.isInteger(pieces) || pieces < 0 || pieces > PIECE_COUNT_MAX) return 'Enter pieces as a whole number.';
  if (sold === null || sold === undefined) return '';
  const left = Math.max(0, sold - returned);
  return pieces > left ? `only ${piecesText(left)} can still be returned.` : '';
}
/** Pieces to record for a return line: as given, or all that are left when the whole line comes back. */
export function returnPieces(line: { pieceCount?: number | null; returnedPieces: number }, given: number | null | undefined, wholeLine: boolean): number | null {
  if (given !== null && given !== undefined) return given;
  return wholeLine && line.pieceCount !== null && line.pieceCount !== undefined ? Math.max(0, line.pieceCount - line.returnedPieces) : null;
}

/**
 * Pieces each edited line leaves on the bill, summed per product. A line sent
 * without pieces (an older app) keeps the pieces the bill recorded for that
 * product, so editing a price there does not lose them. Fills the lines in place.
 */
export function editedPieces(lines: { productId: string; pieceCount: number | null }[], before: { productId: string; pieceCount: number | null }[]): Map<string, number> {
  const recorded = new Map<string, number>();
  for (const item of before) if (item.pieceCount !== null && item.pieceCount !== undefined) recorded.set(item.productId, (recorded.get(item.productId) ?? 0) + item.pieceCount);
  const pieces = new Map<string, number>();
  for (const line of lines) {
    if (line.pieceCount === null && recorded.has(line.productId)) {
      line.pieceCount = recorded.get(line.productId)!;
      recorded.delete(line.productId);
    }
    if (line.pieceCount !== null) pieces.set(line.productId, (pieces.get(line.productId) ?? 0) + line.pieceCount);
  }
  return pieces;
}

// ------------------------------------------------------------------ kg account

export type AccountMovementKind = 'bought' | 'sold' | 'returnedIn' | 'returnedOut' | 'adjusted';
/** One stock movement for the account, on the day it counts: a bill's date, a return's date or an adjustment's. */
export type AccountMovement = {
  productId: string;
  /** India day, yyyy-mm-dd. */
  day: string;
  kind: AccountMovementKind;
  /** Unsigned, except for 'adjusted', which is signed. */
  kg: string | number;
  pieces?: number | null;
  /** Value before GST and after discount; bought, sold and returns only. */
  amount?: string | number | null;
};
export type AccountProduct = {
  id: string;
  name: string;
  section?: string | null;
  finishId?: string | null;
  status: string;
  sellingPrice: string | number;
  purchasePrice?: string | number | null;
  usesFinishRate?: boolean;
};
export type AccountStock = { productId: string; quantity: string | number; pieceCount?: number | null };

export type AccountAmount = { kg: string; pieces: number };
export type AccountFigures = {
  opening: AccountAmount;
  bought: AccountAmount;
  sold: AccountAmount;
  /** Came back from customers. */
  returnedIn: AccountAmount;
  /** Sent back to suppliers. */
  returnedOut: AccountAmount;
  /** Opening stock, counts, damage: signed. */
  adjusted: AccountAmount;
  closing: AccountAmount;
  /** Now, whatever the date range. */
  stock: AccountAmount;
  /** Net of returns, before GST; null when the viewer may not see it. */
  purchaseAmount: string | null;
  saleAmount: string | null;
  /** Value of the stock now. */
  valueAtCost: string | null;
  valueAtSelling: string;
};
export type AccountSection = AccountFigures & { productId: string; name: string; section: string; status: string; sellingPrice: string; usesFinishRate: boolean };
export type AccountFinish = AccountFigures & { finishId: string; name: string; sellingRate: string; status: string; sections: AccountSection[] };
export type AluminiumAccount = { from: string; to: string; finishes: AccountFinish[]; total: AccountFigures };

// Whole grams and paise keep the sums exact.
const grams = (value: string | number | null | undefined) => Math.round(Number(value ?? 0) * 1000);
const paise = (value: string | number | null | undefined) => Math.round(Number(value ?? 0) * 100);
const kgText = (value: number) => (value / 1000).toFixed(3);
const rupeeText = (value: number) => (value / 100).toFixed(2);

type Sum = { kg: number; pieces: number };
type Raw = Record<'opening' | 'closing' | 'stock' | AccountMovementKind, Sum> & { purchase: number; sale: number; cost: number; selling: number };
const zero = (): Sum => ({ kg: 0, pieces: 0 });
const emptyRaw = (): Raw => ({ opening: zero(), bought: zero(), sold: zero(), returnedIn: zero(), returnedOut: zero(), adjusted: zero(), closing: zero(), stock: zero(), purchase: 0, sale: 0, cost: 0, selling: 0 });
const sums = ['opening', 'bought', 'sold', 'returnedIn', 'returnedOut', 'adjusted', 'closing', 'stock'] as const;
/** Which way each kind moves stock. */
const direction: Record<AccountMovementKind, 1 | -1> = { bought: 1, sold: -1, returnedIn: 1, returnedOut: -1, adjusted: 1 };

function addRaw(into: Raw, from: Raw) {
  for (const key of sums) { into[key].kg += from[key].kg; into[key].pieces += from[key].pieces; }
  for (const key of ['purchase', 'sale', 'cost', 'selling'] as const) into[key] += from[key];
}
function figures(raw: Raw, access: { cost: boolean; sales: boolean }): AccountFigures {
  const amounts = Object.fromEntries(sums.map((key) => [key, { kg: kgText(raw[key].kg), pieces: raw[key].pieces }])) as Record<(typeof sums)[number], AccountAmount>;
  return {
    ...amounts,
    purchaseAmount: access.cost ? rupeeText(raw.purchase) : null,
    saleAmount: access.sales ? rupeeText(raw.sale) : null,
    valueAtCost: access.cost ? rupeeText(raw.cost) : null,
    valueAtSelling: rupeeText(raw.selling),
  };
}

/**
 * The kg account of every finish and section for a range of days (inclusive).
 * Closing is the stock now less everything that moved after the range, and
 * opening is closing less what moved in it, so the account always agrees with
 * stock. `movements` needs every movement from `from` onwards.
 */
export function aluminiumAccount(input: {
  from: string;
  to: string;
  finishes: readonly AluminiumFinishRecord[];
  products: readonly AccountProduct[];
  stock: readonly AccountStock[];
  movements: readonly AccountMovement[];
  access: { cost: boolean; sales: boolean };
}): AluminiumAccount {
  const stock = new Map(input.stock.map((row) => [row.productId, row]));
  const byProduct = new Map<string, AccountMovement[]>();
  for (const movement of input.movements) {
    const list = byProduct.get(movement.productId);
    if (list) list.push(movement); else byProduct.set(movement.productId, [movement]);
  }
  const total = emptyRaw();
  const finishes = [...input.finishes].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).flatMap((finish): AccountFinish[] => {
    const finishRaw = emptyRaw();
    const sections = input.products.filter((product) => product.finishId === finish.id).flatMap((product): AccountSection[] => {
      const raw = emptyRaw();
      const row = stock.get(product.id);
      raw.stock = { kg: grams(row?.quantity), pieces: row?.pieceCount ?? 0 };
      raw.closing = { ...raw.stock };
      let moved = false;
      for (const movement of byProduct.get(product.id) ?? []) {
        if (movement.day < input.from) continue;
        const kg = grams(movement.kg);
        const pieces = movement.pieces ?? 0;
        const sign = direction[movement.kind];
        if (movement.day > input.to) {
          raw.closing.kg -= sign * kg;
          raw.closing.pieces -= sign * pieces;
          continue;
        }
        moved = true;
        raw[movement.kind].kg += kg;
        raw[movement.kind].pieces += pieces;
        const amount = paise(movement.amount);
        if (movement.kind === 'bought') raw.purchase += amount;
        if (movement.kind === 'returnedOut') raw.purchase -= amount;
        if (movement.kind === 'sold') raw.sale += amount;
        if (movement.kind === 'returnedIn') raw.sale -= amount;
      }
      const net = (key: keyof Sum) => raw.bought[key] - raw.sold[key] + raw.returnedIn[key] - raw.returnedOut[key] + raw.adjusted[key];
      raw.opening = { kg: raw.closing.kg - net('kg'), pieces: raw.closing.pieces - net('pieces') };
      raw.cost = Math.round((raw.stock.kg * paise(product.purchasePrice)) / 1000);
      raw.selling = Math.round((raw.stock.kg * paise(product.sellingPrice)) / 1000);
      // A deactivated section stays while it still has something to show.
      if (product.status !== 'ACTIVE' && !moved && !raw.stock.kg && !raw.stock.pieces && !raw.opening.kg) return [];
      addRaw(finishRaw, raw);
      return [{ productId: product.id, name: product.name, section: product.section ?? product.name, status: product.status, sellingPrice: rupeeText(paise(product.sellingPrice)), usesFinishRate: !!product.usesFinishRate, ...figures(raw, input.access) }];
    }).sort((a, b) => a.section.localeCompare(b.section, undefined, { numeric: true }));
    if (finish.status !== 'ACTIVE' && !sections.length) return [];
    addRaw(total, finishRaw);
    return [{ finishId: finish.id, name: finish.name, sellingRate: rupeeText(paise(finish.sellingRate)), status: finish.status, ...figures(finishRaw, input.access), sections }];
  });
  return { from: input.from, to: input.to, finishes, total: figures(total, input.access) };
}

const manualTypes = new Set(['OPENING_STOCK', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'DAMAGE', 'EXPIRED']);
/** Whether a ledger row was made by hand (opening stock, a count, damage) rather than by a bill or its return. */
export function isManualStockMovement(type: string, note?: string | null): boolean {
  if (manualTypes.has(type)) return true;
  if (type !== 'RETURN_IN' && type !== 'RETURN_OUT') return false;
  return !/^(?:(?:Cancelled|Edited) (?:sale|purchase) |(?:Credit|Debit) note )/.test(note ?? '');
}

const INDIA_OFFSET_MS = 19_800_000;
/** The India day (yyyy-mm-dd) of a moment. */
export const indiaDayOf = (value: string | Date) => new Date(new Date(value).getTime() + INDIA_OFFSET_MS).toISOString().slice(0, 10);

type BillDate = string | Date;
type Decimalish = string | number | { toString(): string } | null | undefined;
const plain = (value: Decimalish): string => (value === null || value === undefined ? '0' : String(value));
export type AccountBill = {
  status?: string | null;
  date: BillDate;
  items: { id: string; productId: string; quantity: Decimalish; unitsPerOption?: Decimalish; stockQuantity?: Decimalish; pieceCount?: number | null; lineTotal?: Decimalish; discountAmount?: Decimalish }[];
  returns?: { returnDate: BillDate; items: { productId: string; quantity: Decimalish; stockQuantity?: Decimalish; pieceCount?: number | null; lineTotal?: Decimalish; discountAmount?: Decimalish }[] }[];
};

/** A bill's movements for the account, with its returns; a cancelled bill has none. */
export function billAccountMovements(kind: 'sale' | 'purchase', bill: AccountBill): AccountMovement[] {
  if ((bill.status ?? 'COMPLETED') !== 'COMPLETED') return [];
  const line = (item: AccountBill['items'][number] | NonNullable<AccountBill['returns']>[number]['items'][number]) => ({
    productId: item.productId,
    kg: item.stockQuantity !== null && item.stockQuantity !== undefined ? plain(item.stockQuantity) : Number(plain(item.quantity)) * Number('unitsPerOption' in item ? plain(item.unitsPerOption ?? 1) : 1),
    pieces: item.pieceCount ?? null,
    amount: (paise(plain(item.lineTotal)) - paise(plain(item.discountAmount))) / 100,
  });
  return [
    ...bill.items.map((item): AccountMovement => ({ ...line(item), day: indiaDayOf(bill.date), kind: kind === 'sale' ? 'sold' : 'bought' })),
    ...(bill.returns ?? []).flatMap((note) => note.items.map((item): AccountMovement => ({ ...line(item), day: indiaDayOf(note.returnDate), kind: kind === 'sale' ? 'returnedIn' : 'returnedOut' }))),
  ];
}
