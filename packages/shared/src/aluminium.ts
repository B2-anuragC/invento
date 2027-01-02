// Aluminium. A shop sells profile sections ("3 Track Top") in several finishes
// (Silver, Color, Wooden). All sections of one finish are weighed together, so
// weight, rate and money belong to the finish: each finish has its own KG
// product (the "finish stock" product), and a bill has one line per finish,
// kg × rate. The sections on that line are only named, with pieces and/or cut
// feet. A section is its own product stocked in feet, shown as pieces + feet
// using the section's full piece length.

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

/** A section is stocked in feet. */
export const SECTION_UNIT = 'FOOT';
/** The usual full length of one piece, in feet, until a section says otherwise. */
export const DEFAULT_PIECE_LENGTH_FEET = 16;
export const PIECE_LENGTH_MAX_FEET = 100;

type SectionLike = { finishId?: string | null; section?: string | null };
/** Whether a product is an aluminium section: named under a finish's line on a bill, stocked in pieces and feet. */
export const isAluminiumSection = (product: SectionLike | null | undefined): boolean => !!product?.finishId && !!product.section;
/** Whether a product is a finish's own KG product: what a bill line of aluminium points at. */
export const isFinishStock = (product: SectionLike | null | undefined): boolean => !!product?.finishId && !product.section;
/** Either of the two: nothing here is sold like an ordinary product. */
export const isAluminium = (product: SectionLike | null | undefined): boolean => !!product?.finishId;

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
  if (product.unit !== SECTION_UNIT) return 'An aluminium section is stocked in feet; its weight belongs to the finish. Update the app and add it again.';
  if (product.sellingOptions?.length) return 'An aluminium section is billed by the weight of its finish. Remove its selling options first.';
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

/** The id of a finish's KG product. It follows from the finish, so a phone can name it before the server has answered. */
export const finishStockId = (finishId: string) => `alu_${finishId}`;
/** "Aluminium Silver": the name of a finish's KG product, as printed on a bill line. */
export const finishStockName = (finish: string) => `Aluminium ${tidy(finish)}`.slice(0, 160);
/** A SKU for a finish's KG product ("ALU-KG-SILVER"), numbered when it is already taken. */
export function finishStockSku(finish: string, taken: ReadonlySet<string> = new Set()): string {
  const base = `ALU-KG-${finish.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'FINISH'}`;
  let sku = base;
  for (let next = 2; taken.has(sku); next++) sku = `${base}-${next}`;
  return sku;
}

// ------------------------------------------------------------ pieces and feet

// Feet have at most two decimals; whole hundredths keep the sums exact.
const hundredths = (value: string | number | null | undefined) => Math.round(Number(value ?? 0) * 100);
const feetNumber = (value: number) => Number((value / 100).toFixed(2));
/** "12.5" for 12.50, "16" for 16.00 */
export const feetText = (value: string | number) => String(feetNumber(hundredths(value)));

/** A full length as typed, or the usual one when blank. */
export const pieceLengthOf = (value: string | number | null | undefined) => (value === null || value === undefined || String(value).trim() === '' || !(Number(value) > 0) ? DEFAULT_PIECE_LENGTH_FEET : feetNumber(hundredths(value)));
export function pieceLengthError(value: string, optional = true): string {
  const typed = value.trim();
  if (!typed) return optional ? '' : 'Enter the full length of one piece in feet.';
  return /^\d{1,3}(?:\.\d{1,2})?$/.test(typed) && Number(typed) > 0 && Number(typed) <= PIECE_LENGTH_MAX_FEET ? '' : `Enter the full length in feet, up to ${PIECE_LENGTH_MAX_FEET}, with up to two decimal places.`;
}
/** Checks cut feet typed on a form. Blank is fine. */
export function feetError(value: string): string {
  const typed = value.trim();
  return !typed || /^\d{1,6}(?:\.\d{1,2})?$/.test(typed) ? '' : 'Enter feet as a number with up to two decimal places.';
}

/** Feet that pieces and cut feet take from (or add to) a section's stock. */
export const sectionFeet = (pieces: number | null | undefined, feet: string | number | null | undefined, length: string | number | null | undefined): number =>
  feetNumber((pieces ?? 0) * hundredths(pieceLengthOf(length)) + hundredths(feet));

/** A section's stock in feet as whole pieces and the feet left over. Below zero, both carry the minus. */
export function piecesAndFeet(totalFeet: string | number | null | undefined, length: string | number | null | undefined): { pieces: number; feet: number } {
  const total = hundredths(totalFeet);
  const full = hundredths(pieceLengthOf(length));
  const sign = total < 0 ? -1 : 1;
  const pieces = Math.floor(Math.abs(total) / full);
  // `|| 0` keeps a zero from showing as -0.
  return { pieces: sign * pieces || 0, feet: sign * feetNumber(Math.abs(total) - pieces * full) || 0 };
}
/** "8 pcs + 5 ft", "8 pcs", "5 ft"; "0 pcs" when there is neither. */
export function piecesFeetText(pieces: number | null | undefined, feet: string | number | null | undefined): string {
  const parts = [pieces ? piecesText(pieces) : '', hundredths(feet) ? `${feetText(feet ?? 0)} ft` : ''].filter(Boolean);
  return parts.length ? parts.join(' + ') : '0 pcs';
}
/** As piecesFeetText, naming the piece length when it is not the usual one: "5 pcs of 14 ft + 3 ft". */
export function piecesOfLengthText(pieces: number | null | undefined, feet: string | number | null | undefined, lengthFeet: string | number | null | undefined): string {
  const length = pieceLengthOf(lengthFeet);
  if (!pieces || length === DEFAULT_PIECE_LENGTH_FEET) return piecesFeetText(pieces, feet);
  return [`${piecesText(pieces)} of ${feetText(length)} ft`, hundredths(feet) ? `${feetText(feet ?? 0)} ft` : ''].filter(Boolean).join(' + ');
}
/** A section's stock as text: "7 pcs + 11 ft", or "1 pc + 5 ft short" below zero. */
export const sectionStockText = (totalFeet: string | number | null | undefined, length: string | number | null | undefined) => {
  const { pieces, feet } = piecesAndFeet(totalFeet, length);
  return pieces < 0 || feet < 0 ? `${piecesFeetText(-pieces, -feet)} short` : piecesFeetText(pieces, feet);
};

/** Feet moved in or out of a section as text: "7 pcs + 11 ft", "−(2 pcs + 5 ft)". */
export function sectionMovementText(feet: string | number | null | undefined, length: string | number | null | undefined): string {
  const text = sectionStockText(Math.abs(Number(feet ?? 0)), length);
  return Number(feet ?? 0) < 0 && text !== '0 pcs' ? (text.includes('+') ? `−(${text})` : `−${text}`) : text;
}

/** A section named under a finish's line: pieces and/or cut feet. `lengthFeet` is the piece length when it is not the section's own. */
export type LineSection = { productId: string; pieces?: number | null; feet?: string | number | null; lengthFeet?: string | number | null };
export const SECTIONS_ON_FINISH_ONLY_MESSAGE = 'Sections can only be listed under an aluminium line.';
export const SECTION_LINE_MESSAGE = 'Aluminium is billed by the weight of the finish. Update the app, then add the sections under the finish.';
export const SECTIONS_MAX = 100;
/** A bill from before aluminium was weighed per finish: each section has its own kg line. It can be viewed, nothing more. */
export const OLD_ALUMINIUM_BILL_MESSAGE = 'This bill lists aluminium sections by weight, the old way, so it cannot be changed, returned or cancelled.';
export const NO_SECTIONS_MESSAGE = 'name at least one section.';
/** What is wrong with one section row of a line, or ''. */
export function lineSectionError(row: LineSection): string {
  const pieces = row.pieces ?? 0;
  if (!Number.isInteger(pieces) || pieces < 0 || pieces > PIECE_COUNT_MAX) return 'Enter pieces as a whole number.';
  const feet = Number(row.feet ?? 0);
  if (!Number.isFinite(feet) || feet < 0 || feet > 999_999.99 || hundredths(feet) / 100 !== feet) return 'Enter feet as a number with up to two decimal places.';
  if (row.lengthFeet !== null && row.lengthFeet !== undefined && String(row.lengthFeet) !== '') return pieceLengthError(String(row.lengthFeet));
  return '';
}

/** A bundle on a purchase line: what it weighs and the sections inside it. */
export type LineBundle = { kg: string | number; sections: LineSection[] };
export const BUNDLES_MAX = 100;
/** The kg of all bundles together, which is the line's quantity. */
export const bundlesKg = (bundles: readonly { kg: string | number }[]): string => String(bundles.reduce((sum, bundle) => sum + (thousandths(bundle.kg) || 0), 0) / 1000);
/** What is wrong with the bundles of a line, or ''. `quantity` is the line's kg, when it is known apart from them. */
export function bundlesError(bundles: readonly LineBundle[], quantity?: string | number): string {
  if (!bundles.length || bundles.length > BUNDLES_MAX) return `enter 1 to ${BUNDLES_MAX} bundles.`;
  for (const [index, bundle] of bundles.entries()) {
    const at = `bundle ${index + 1}: `;
    if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(String(bundle.kg)) || Number(bundle.kg) <= 0) return `${at}enter its weight in kg.`;
    if (!bundle.sections.length) return `${at}${NO_SECTIONS_MESSAGE}`;
    if (new Set(bundle.sections.map((row) => row.productId)).size !== bundle.sections.length) return `${at}a section is listed twice.`;
    for (const row of bundle.sections) { const problem = lineSectionError(row); if (problem) return `${at}${problem}`; }
  }
  return quantity !== undefined && thousandths(quantity) !== thousandths(bundlesKg(bundles)) ? 'the bundles do not add up to the total kg.' : '';
}
/**
 * The sections of all bundles together, one row per section. Pieces of a length other than the
 * one most pieces have are added as feet, so the feet stay exact.
 */
export function bundleSections(bundles: readonly LineBundle[], ownLength: (productId: string) => string | number | null | undefined): LineSection[] {
  const found = new Map<string, { feet: number; lengths: Map<number, number> }>();
  for (const row of bundles.flatMap((bundle) => bundle.sections)) {
    const entry = found.get(row.productId) ?? { feet: 0, lengths: new Map<number, number>() };
    const length = pieceLengthOf(row.lengthFeet ?? ownLength(row.productId));
    entry.feet += hundredths(row.feet);
    entry.lengths.set(length, (entry.lengths.get(length) ?? 0) + (row.pieces ?? 0));
    found.set(row.productId, entry);
  }
  return [...found].map(([productId, entry]) => {
    const [main, ...others] = [...entry.lengths].sort((a, b) => b[1] - a[1]);
    const cut = others.reduce((sum, [length, pieces]) => sum + pieces * hundredths(length), entry.feet);
    return { productId, pieces: main[1], ...(cut ? { feet: feetText(cut / 100) } : {}), lengthFeet: feetText(main[0]) };
  });
}
/** "3 Track Top 12 pcs, Interlock 6 ft": the sections of a line in one sentence. */
export const lineSectionsText = (rows: readonly { name: string; pieces?: number | null; feet?: string | number | null }[]) =>
  rows.map((row) => (row.pieces || hundredths(row.feet) ? `${row.name} ${piecesFeetText(row.pieces, row.feet)}` : row.name)).join(', ');

/**
 * Feet each section of a return line may still send back, and what is wrong with the rows given, or ''.
 * `sold` and `returned` are the line's rows in stock feet.
 */
export function returnSectionsError(sold: readonly { productId: string; name?: string; stockFeet: string | number }[], returned: readonly { productId: string; stockFeet: string | number }[], rows: readonly (LineSection & { stockFeet: number })[]): string {
  const left = new Map<string, number>();
  for (const row of sold) left.set(row.productId, (left.get(row.productId) ?? 0) + hundredths(row.stockFeet));
  for (const row of returned) left.set(row.productId, (left.get(row.productId) ?? 0) - hundredths(row.stockFeet));
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.productId)) return 'a section is listed twice.';
    seen.add(row.productId);
    if (!left.has(row.productId)) return 'a section that is not on this line cannot be returned.';
    const problem = lineSectionError(row);
    if (problem) return problem;
    if (hundredths(row.stockFeet) > Math.max(0, left.get(row.productId)!)) return `only ${feetText(Math.max(0, left.get(row.productId)!) / 100)} ft of ${sold.find((entry) => entry.productId === row.productId)?.name || 'this section'} can still be returned.`;
  }
  return '';
}

/** Checks pieces typed on a form: a whole number, 0 for a cut piece. Blank is an error unless optional. */
export function pieceCountError(value: string, optional = false): string {
  const typed = value.trim();
  if (!typed) return optional ? '' : 'Enter the pieces (0 for a cut piece).';
  return /^\d{1,8}$/.test(typed) && Number(typed) <= PIECE_COUNT_MAX ? '' : 'Enter pieces as a whole number.';
}

/** "22 pcs" */
export const piecesText = (pieces: number) => `${pieces} ${Math.abs(pieces) === 1 ? 'pc' : 'pcs'}`;

// ------------------------------------------------------------------ the account

export type AccountMovementKind = 'bought' | 'sold' | 'returnedIn' | 'returnedOut' | 'adjusted';
/** One stock movement for the account, on the day it counts: a bill's date, a return's date or an adjustment's. */
export type AccountMovement = {
  /** A finish's KG product (quantity in kg) or a section (quantity in feet). */
  productId: string;
  /** India day, yyyy-mm-dd. */
  day: string;
  kind: AccountMovementKind;
  /** Unsigned, except for 'adjusted', which is signed. */
  quantity: string | number;
  /** Value before GST and after discount; bought, sold and returns of a finish only. */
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
  pieceLengthFeet?: string | number | null;
};
export type AccountStock = { productId: string; quantity: string | number };

const movementKeys = ['opening', 'bought', 'sold', 'returnedIn', 'returnedOut', 'adjusted', 'closing', 'stock'] as const;
type MovementKey = (typeof movementKeys)[number];
/**
 * What moved in the range. `returnedIn` came back from customers, `returnedOut` went back to suppliers,
 * `adjusted` (signed) is opening stock, counts and damage, and `stock` is now, whatever the range.
 */
export type AccountQuantities = Record<MovementKey, string>;
/** A finish, in kg. */
export type AccountFigures = AccountQuantities & {
  /** Net of returns, before GST; null when the viewer may not see it. */
  purchaseAmount: string | null;
  saleAmount: string | null;
  /** Value of the stock now. */
  valueAtCost: string | null;
  valueAtSelling: string;
};
/** A section, in feet: it has no weight or money of its own. */
export type AccountSection = AccountQuantities & { productId: string; name: string; section: string; status: string; lengthFeet: string };
export type AccountFinish = AccountFigures & { finishId: string; /** Its KG product; null when it has none yet. */ productId: string | null; name: string; sellingRate: string; status: string; sections: AccountSection[] };
export type AluminiumAccount = { from: string; to: string; finishes: AccountFinish[]; total: AccountFigures };

// Whole thousandths and paise keep the sums exact.
const thousandths = (value: string | number | null | undefined) => Math.round(Number(value ?? 0) * 1000);
const paise = (value: string | number | null | undefined) => Math.round(Number(value ?? 0) * 100);
const quantityText = (value: number) => (value / 1000).toFixed(3);
const rupeeText = (value: number) => (value / 100).toFixed(2);

type Raw = Record<MovementKey, number> & { purchase: number; sale: number; cost: number; selling: number; moved: boolean };
const emptyRaw = (): Raw => ({ opening: 0, bought: 0, sold: 0, returnedIn: 0, returnedOut: 0, adjusted: 0, closing: 0, stock: 0, purchase: 0, sale: 0, cost: 0, selling: 0, moved: false });
/** Which way each kind moves stock. */
const direction: Record<AccountMovementKind, 1 | -1> = { bought: 1, sold: -1, returnedIn: 1, returnedOut: -1, adjusted: 1 };
const quantities = (raw: Raw) => Object.fromEntries(movementKeys.map((key) => [key, quantityText(raw[key])])) as AccountQuantities;
const figures = (raw: Raw, access: { cost: boolean; sales: boolean }): AccountFigures => ({
  ...quantities(raw),
  purchaseAmount: access.cost ? rupeeText(raw.purchase) : null,
  saleAmount: access.sales ? rupeeText(raw.sale) : null,
  valueAtCost: access.cost ? rupeeText(raw.cost) : null,
  valueAtSelling: rupeeText(raw.selling),
});

/**
 * The account of every finish (in kg, with money) and of its sections (in feet)
 * for a range of days (inclusive). Closing is the stock now less everything
 * that moved after the range, and opening is closing less what moved in it, so
 * the account always agrees with stock. `movements` needs every movement from
 * `from` onwards.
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
  const account = (productId: string | undefined): Raw => {
    const raw = emptyRaw();
    if (!productId) return raw;
    raw.stock = thousandths(stock.get(productId)?.quantity);
    raw.closing = raw.stock;
    for (const movement of byProduct.get(productId) ?? []) {
      if (movement.day < input.from) continue;
      const quantity = thousandths(movement.quantity);
      const sign = direction[movement.kind];
      if (movement.day > input.to) {
        raw.closing -= sign * quantity;
        continue;
      }
      raw.moved = true;
      raw[movement.kind] += quantity;
      const amount = paise(movement.amount);
      if (movement.kind === 'bought') raw.purchase += amount;
      if (movement.kind === 'returnedOut') raw.purchase -= amount;
      if (movement.kind === 'sold') raw.sale += amount;
      if (movement.kind === 'returnedIn') raw.sale -= amount;
    }
    raw.opening = raw.closing - (raw.bought - raw.sold + raw.returnedIn - raw.returnedOut + raw.adjusted);
    return raw;
  };
  const total = emptyRaw();
  const finishes = [...input.finishes].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).flatMap((finish): AccountFinish[] => {
    const own = input.products.find((product) => product.finishId === finish.id && !product.section);
    const raw = account(own?.id);
    raw.cost = Math.round((raw.stock * paise(own?.purchasePrice)) / 1000);
    raw.selling = Math.round((raw.stock * paise(own?.sellingPrice ?? finish.sellingRate)) / 1000);
    const sections = input.products.filter((product) => product.finishId === finish.id && !!product.section).flatMap((product): AccountSection[] => {
      const feet = account(product.id);
      // A deactivated section stays while it still has something to show.
      if (product.status !== 'ACTIVE' && !feet.moved && !feet.stock && !feet.opening) return [];
      return [{ productId: product.id, name: product.name, section: product.section ?? product.name, status: product.status, lengthFeet: feetText(pieceLengthOf(product.pieceLengthFeet)), ...quantities(feet) }];
    }).sort((a, b) => a.section.localeCompare(b.section, undefined, { numeric: true }));
    if (finish.status !== 'ACTIVE' && !sections.length && !raw.moved && !raw.stock && !raw.opening) return [];
    for (const key of [...movementKeys, 'purchase', 'sale', 'cost', 'selling'] as const) total[key] += raw[key];
    return [{ finishId: finish.id, productId: own?.id ?? null, name: finish.name, sellingRate: rupeeText(paise(finish.sellingRate)), status: finish.status, ...figures(raw, input.access), sections }];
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
type AccountBillSection = { productId: string; stockFeet: Decimalish };
type AccountBillLine = { productId: string; quantity: Decimalish; unitsPerOption?: Decimalish; stockQuantity?: Decimalish; lineTotal?: Decimalish; discountAmount?: Decimalish; sections?: readonly AccountBillSection[] | null };
export type AccountBill = {
  status?: string | null;
  date: BillDate;
  items: (AccountBillLine & { id: string })[];
  returns?: { returnDate: BillDate; items: AccountBillLine[] }[];
};

/** A bill's movements for the account, with its returns: each line in its product's unit, and each section under it in feet. A cancelled bill has none. */
export function billAccountMovements(kind: 'sale' | 'purchase', bill: AccountBill): AccountMovement[] {
  if ((bill.status ?? 'COMPLETED') !== 'COMPLETED') return [];
  const lines = (items: readonly AccountBillLine[], day: string, moved: AccountMovementKind): AccountMovement[] => items.flatMap((item) => [
    {
      productId: item.productId, day, kind: moved,
      quantity: item.stockQuantity !== null && item.stockQuantity !== undefined ? plain(item.stockQuantity) : Number(plain(item.quantity)) * Number(plain(item.unitsPerOption ?? 1)),
      amount: (paise(plain(item.lineTotal)) - paise(plain(item.discountAmount))) / 100,
    },
    ...(item.sections ?? []).map((row): AccountMovement => ({ productId: row.productId, day, kind: moved, quantity: plain(row.stockFeet) })),
  ]);
  return [
    ...lines(bill.items, indiaDayOf(bill.date), kind === 'sale' ? 'sold' : 'bought'),
    ...(bill.returns ?? []).flatMap((note) => lines(note.items, indiaDayOf(note.returnDate), kind === 'sale' ? 'returnedIn' : 'returnedOut')),
  ];
}
