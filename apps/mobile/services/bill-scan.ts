// Review of a scanned handwritten sale bill: each line the reader found becomes
// an editable line the person checks before the bill opens in the quick sale.
// Pure, so it is tested without the camera, the AI or the screen.
import { confidenceBand, feetText, isAluminiumSection, isFinishStock, sellingUnitConversion, type LearnedAlias, type SaleBillScan, type SaleScanLine, type ScanBox } from '@invento/shared';
import { sectionAmountText, sectionDraftError, type SectionDraft } from './aluminium';
import { sameLine } from './bill-lines';

type ScanProduct = { id: string; name: string; sku: string; unit: string; sellingPrice: string; status?: string; finishId?: string | null; section?: string | null; sellingOptions?: Array<{ id: string; unit: string; sellingPrice: string }> };

export type ReviewLine = {
  id: string;
  scanned: SaleScanLine;
  /** False when the person removed it from the bill. */
  included: boolean;
  productId: string | null;
  optionId?: string;
  /** In the unit the bill will use: the option's, else the product's. */
  quantity: string;
  price: string;
  /** True once the person picked or confirmed the product themselves. */
  confirmed: boolean;
  /** How a written unit was turned into the product's unit, e.g. "500 g → 0.5 kg". */
  converted?: string;
  /**
   * True for an aluminium section: it has pieces and cut feet, never a weight or
   * price. The weight and rate are on the line of its finish.
   */
  section?: boolean;
  pieces?: string;
  feet?: string;
};

export type ReviewStatus = 'ready' | 'check' | 'pick' | 'fix' | 'removed';

const QUANTITY = /^\d{1,9}(?:\.\d{1,3})?$/;
const PRICE = /^\d{1,10}(?:\.\d{1,2})?$/;
const unitLabel = (unit: string) => ({ KG: 'kg', GRAM: 'g', LITRE: 'L', MILLILITRE: 'ml', METRE: 'm', FOOT: 'ft' } as Record<string, string>)[unit] ?? unit.toLowerCase();
const trimNumber = (value: number, places: number) => Number(value.toFixed(places)).toString();

/** The written price per unit: the rate, or amount ÷ quantity. */
function writtenRate(line: SaleScanLine): number | null {
  if (line.rate !== null && Number(line.rate) > 0) return Number(line.rate);
  const quantity = Number(line.quantity);
  if (line.amount !== null && line.quantity !== null && quantity > 0) return Number(line.amount) / quantity;
  return null;
}

/** What a bill says about an aluminium section: pieces, cut feet, and a weight of its own when one is written. */
function readSection(scanned: SaleScanLine): { pieces: string; feet: string; kg: number | null; rate: number | null } {
  const quantity = scanned.quantity === null ? null : Number(scanned.quantity);
  let pieces = scanned.pieces ?? null;
  let feet = scanned.feet == null ? null : Number(scanned.feet);
  let kg: number | null = null;
  const priced = scanned.rate !== null || scanned.amount !== null;
  if (quantity !== null && quantity > 0) {
    if (scanned.unit === 'KG') kg = quantity;
    else if (scanned.unit === 'GRAM') kg = quantity / 1000;
    else if (scanned.unit === 'FOOT') feet ??= quantity;
    else if (scanned.unit === 'PIECE') pieces ??= quantity;
    // No unit: a whole number without a price is a count, anything else a weight.
    else if (scanned.unit === null && !priced && Number.isInteger(quantity) && feet === null) pieces ??= quantity;
    else if (scanned.unit === null && priced) kg = quantity;
  }
  return { pieces: pieces !== null && Number.isInteger(pieces) && pieces > 0 ? String(pieces) : '', feet: feet !== null && feet > 0 ? feetText(feet) : '', kg, rate: kg === null ? null : writtenRate(scanned) };
}

/** Sets a line to a product, converting a written weight/volume/length into the product's own unit when needed. */
export function assignProduct(line: ReviewLine, product: ScanProduct | undefined, optionId?: string): ReviewLine {
  if (!product) return { ...line, productId: null, optionId: undefined, converted: undefined, section: undefined, pieces: undefined, feet: undefined };
  if (isAluminiumSection(product)) {
    const { pieces, feet } = readSection(line.scanned);
    return { ...line, productId: product.id, optionId: undefined, converted: undefined, quantity: '', price: '', section: true, pieces, feet };
  }
  const option = product.sellingOptions?.find((entry) => entry.id === optionId);
  const unit = option?.unit ?? product.unit;
  const written = line.scanned.unit;
  let quantity = line.scanned.quantity !== null ? Number(line.scanned.quantity) : null;
  let rate = writtenRate(line.scanned);
  let converted: string | undefined;
  if (written && written !== unit && quantity !== null) {
    const conversion = sellingUnitConversion(unit, null, written);
    if (conversion && !conversion.perOption && conversion.unit === unit) {
      const factor = conversion.numerator / conversion.denominator;
      const next = quantity * factor;
      converted = `${trimNumber(quantity, 3)} ${unitLabel(written)} → ${trimNumber(next, 3)} ${unitLabel(unit)}`;
      quantity = next;
      if (rate !== null) rate = rate / factor;
    }
  }
  // Aluminium is sold by weight: a number of pieces or feet is never taken as kg.
  if (isFinishStock(product) && (written === 'PIECE' || written === 'FOOT')) quantity = null;
  const fallback = Number(option?.sellingPrice ?? product.sellingPrice);
  return {
    ...line,
    productId: product.id,
    optionId: option?.id,
    quantity: quantity !== null && Number.isFinite(quantity) ? trimNumber(quantity, 3) : '',
    price: rate !== null && Number.isFinite(rate) ? rate.toFixed(2) : Number.isFinite(fallback) && fallback > 0 ? fallback.toFixed(2) : '',
    converted,
    section: undefined, pieces: undefined, feet: undefined,
  };
}

const ADDED_WEIGHT = 'weight-';

/**
 * Gives every aluminium finish on the bill its one line with the weight and
 * rate. When the bill writes a weight beside each section instead, they are
 * added up; the person checks the sum when a section has none or the rates differ.
 */
export function withFinishWeights(lines: ReviewLine[], products: ScanProduct[]): ReviewLine[] {
  const productOf = (line: ReviewLine) => products.find((product) => product.id === line.productId);
  const finishIds = new Set(lines.filter((line) => line.section).map((line) => productOf(line)?.finishId).filter(Boolean));
  let result = lines.filter((line) => !line.id.startsWith(ADDED_WEIGHT) || finishIds.has(productOf(line)?.finishId));
  for (const finishId of finishIds) {
    const finish = products.find((product) => product.finishId === finishId && isFinishStock(product));
    if (!finish) continue;
    const weight = result.find((line) => line.productId === finish.id);
    if (weight && (weight.quantity !== '' || weight.confirmed)) continue;
    const own = result.filter((line) => line.section && line.included && productOf(line)?.finishId === finishId).map((line) => readSection(line.scanned));
    const weighed = own.filter((row) => row.kg !== null);
    const kg = weighed.reduce((sum, row) => sum + row.kg!, 0);
    const rates = weighed.flatMap((row) => (row.rate === null ? [] : [row.rate]));
    const amount = weighed.reduce((sum, row) => sum + row.kg! * (row.rate ?? Number(finish.sellingPrice)), 0);
    const sure = weighed.length === own.length && new Set(rates.map((rate) => rate.toFixed(2))).size <= 1;
    const quantity = kg > 0 ? trimNumber(kg, 3) : '';
    if (weight) { result = result.map((line) => (line === weight ? { ...line, quantity } : line)); continue; }
    const base = blankReviewLine(`${ADDED_WEIGHT}${finishId}`);
    const price = rates.length ? amount / kg : Number(finish.sellingPrice);
    const added: ReviewLine = { ...base, scanned: { ...base.scanned, confidence: sure ? 1 : 0.75 }, productId: finish.id, quantity, price: price > 0 ? price.toFixed(2) : '', confirmed: false };
    const first = result.findIndex((line) => line.section && productOf(line)?.finishId === finishId);
    result = [...result.slice(0, first), added, ...result.slice(first)];
  }
  return result;
}

export function initialReviewLines(scan: SaleBillScan, products: ScanProduct[]): ReviewLine[] {
  return withFinishWeights(scan.lines.map((scanned) => {
    const base: ReviewLine = { id: scanned.id, scanned, included: true, productId: null, quantity: scanned.quantity ?? '', price: '', confirmed: false };
    const product = scanned.match ? products.find((entry) => entry.id === scanned.match!.productId && entry.status !== 'INACTIVE') : undefined;
    if (!product) {
      const rate = writtenRate(scanned);
      return { ...base, price: rate !== null ? rate.toFixed(2) : '' };
    }
    return assignProduct(base, product, scanned.match?.optionId);
  }), products);
}

/**
 * After the shop's products load late (the first load failed), matches again
 * the lines that still have no product. Lines the person already set, and
 * whether a line is kept, are left as they are.
 */
export function rematchUnpicked(lines: ReviewLine[], scan: SaleBillScan, products: ScanProduct[]): ReviewLine[] {
  const fresh = new Map(initialReviewLines(scan, products).map((line) => [line.id, line]));
  return withFinishWeights(lines.map((line) => {
    if (line.productId) return line;
    const next = fresh.get(line.id);
    return next?.productId ? { ...next, included: line.included } : line;
  }), products);
}

/** Why the line can't go on the bill yet, or ''. */
export function reviewLineError(line: ReviewLine, product: ScanProduct | undefined): string {
  if (!line.included) return '';
  if (!line.productId || !product) return 'Choose the product for this line.';
  if (line.section) return sectionDraftError({ productId: line.productId, pieces: line.pieces ?? '', feet: line.feet ?? '' });
  if (!QUANTITY.test(line.quantity) || Number(line.quantity) <= 0) return isFinishStock(product) ? 'Enter the total weight in kg.' : 'Enter a quantity greater than zero.';
  const unit = product.sellingOptions?.find((option) => option.id === line.optionId)?.unit ?? product.unit;
  if ((unit === 'PIECE' || line.optionId) && !Number.isInteger(Number(line.quantity))) return 'Enter a whole number of pieces.';
  if (!PRICE.test(line.price) || Number(line.price) <= 0) return 'Enter a price greater than zero.';
  return '';
}

export function reviewStatus(line: ReviewLine, product: ScanProduct | undefined): ReviewStatus {
  if (!line.included) return 'removed';
  if (!line.productId) return 'pick';
  if (reviewLineError(line, product)) return 'fix';
  if (line.confirmed) return 'ready';
  const band = confidenceBand(line.scanned.confidence);
  return band === 'confident' ? 'ready' : band === 'check' ? 'check' : 'pick';
}

/** Lines still needing the person: no product, a bad value, or a low-confidence guess not yet confirmed. */
export function blockingLines(lines: ReviewLine[], products: ScanProduct[]): ReviewLine[] {
  return lines.filter((line) => {
    const status = reviewStatus(line, products.find((product) => product.id === line.productId));
    return status === 'pick' || status === 'fix';
  });
}

/** A line the person adds for an item the reader missed: nothing was written, so it has no box and teaches no name. */
export function blankReviewLine(id: string): ReviewLine {
  return { id, scanned: { id, text: '', name: '', quantity: null, unit: null, rate: null, amount: null, box: null, readConfidence: 1, confidence: 1, match: null, candidates: [] }, included: true, productId: null, quantity: '', price: '', confirmed: true };
}

/** What the button on a line's row does: nothing left to do, confirm it, choose its product, fix a value, or bring it back. */
export type RowAction = 'done' | 'ok' | 'choose' | 'fix' | 'undo';

export function rowAction(line: ReviewLine, product: ScanProduct | undefined): RowAction {
  const status = reviewStatus(line, product);
  if (status === 'removed') return 'undo';
  if (!line.productId || !product) return 'choose';
  if (status === 'fix') return 'fix';
  return status === 'ready' ? 'done' : 'ok';
}

const amountOf = (line: ReviewLine) => (Number(line.quantity) || 0) * (Number(line.price) || 0);

export type FinishGroup = {
  finishId: string;
  name: string;
  /** The weight line first, then the sections. Counts, kg and amount leave out removed lines. */
  lines: ReviewLine[];
  sections: number;
  kg: number;
  amount: number;
  /** The rate per kg, or null when it is missing or two weight lines differ. */
  rate: string | null;
  /** The most urgent thing inside: red before amber before green. */
  action: 'done' | 'ok' | 'choose';
};

/**
 * How the review list is laid out: one group for each aluminium finish on the
 * bill (in the shop's finish order) holding its weight line and
 * sections, then every other
 * line in bill order. A line with no product yet is never in a group.
 */
export function reviewLayout(lines: ReviewLine[], products: ScanProduct[], finishes: ReadonlyArray<{ id: string; name: string }>): { groups: FinishGroup[]; rest: ReviewLine[] } {
  const productOf = (line: ReviewLine) => products.find((product) => product.id === line.productId);
  const groups: FinishGroup[] = [];
  const grouped = new Set<string>();
  for (const finish of finishes) {
    const inside = lines.filter((line) => productOf(line)?.finishId === finish.id).sort((a, b) => Number(Boolean(a.section)) - Number(Boolean(b.section)));
    if (!inside.length) continue;
    const kept = inside.filter((line) => line.included);
    const weights = kept.filter((line) => !line.section);
    const rates = new Set(weights.map((line) => Number(line.price).toFixed(2)));
    const actions = inside.map((line) => rowAction(line, productOf(line)));
    groups.push({
      finishId: finish.id,
      name: finish.name,
      lines: inside,
      sections: kept.length - weights.length,
      kg: kept.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0),
      amount: kept.reduce((sum, line) => sum + amountOf(line), 0),
      rate: rates.size === 1 && Number([...rates][0]) > 0 ? [...rates][0] : null,
      action: actions.some((action) => action === 'choose' || action === 'fix') ? 'choose' : actions.includes('ok') ? 'ok' : 'done',
    });
    inside.forEach((line) => grouped.add(line.id));
  }
  return { groups, rest: lines.filter((line) => !grouped.has(line.id)) };
}

/** The lines still to look at, in the order the list shows them: those to confirm, and those that stop the bill. */
export function linesNeeding(ordered: ReviewLine[], products: ScanProduct[]): { check: string[]; fix: string[]; choosing: boolean } {
  const check: string[] = [];
  const fix: string[] = [];
  let choosing = true;
  for (const line of ordered) {
    const action = rowAction(line, products.find((product) => product.id === line.productId));
    if (action === 'ok') check.push(line.id);
    if (action === 'choose' || action === 'fix') fix.push(line.id);
    if (action === 'fix') choosing = false;
  }
  return { check, fix, choosing };
}

/** The next id after `current` in `ids`, going round; the first when `current` is not among them. */
export function nextOf(ids: string[], current: string | null): string | null {
  if (!ids.length) return null;
  return ids[(ids.indexOf(current ?? '') + 1) % ids.length];
}

export type QuickLine = { productId: string; optionId?: string; quantity: string; price: string; sections?: SectionDraft[] };

/** The kept lines as quick-sale lines; the same product at the same price becomes one line, and sections go under their finish. */
export function toQuickLines(lines: ReviewLine[], products: ScanProduct[] = []): QuickLine[] {
  const result: QuickLine[] = [];
  const productOf = (id: string) => products.find((product) => product.id === id);
  for (const line of lines) {
    if (!line.included || !line.productId || line.section) continue;
    const next: QuickLine = { productId: line.productId, ...(line.optionId ? { optionId: line.optionId } : {}), quantity: line.quantity, price: Number(line.price).toFixed(2), ...(isFinishStock(productOf(line.productId)) ? { sections: [] } : {}) };
    const same = result.find((entry) => sameLine(entry, next) && entry.price === next.price);
    if (same) same.quantity = trimNumber(Number(same.quantity) + Number(next.quantity), 3);
    else result.push(next);
  }
  for (const line of lines) {
    if (!line.included || !line.productId || !line.section) continue;
    const finishId = productOf(line.productId)?.finishId;
    const finish = products.find((product) => product.finishId === finishId && isFinishStock(product));
    if (!finish) continue;
    let bill = result.find((entry) => entry.productId === finish.id);
    // Its weight line was removed: the sale asks for the kg.
    if (!bill) result.push(bill = { productId: finish.id, quantity: '', price: Number(finish.sellingPrice).toFixed(2), sections: [] });
    const rows = (bill.sections ??= []);
    const row = rows.find((entry) => entry.productId === line.productId);
    const add = (a: string, b = '') => (Number(a) + Number(b) ? feetText(Number(a) + Number(b)) : '');
    if (row) { row.pieces = add(row.pieces, line.pieces); row.feet = add(row.feet, line.feet); }
    else rows.push({ productId: line.productId, pieces: line.pieces ?? '', feet: line.feet ?? '' });
  }
  return result;
}

/** "12 pcs + 5 ft" of a section's row, or a note that only its name was read. */
export const sectionRowText = (line: Pick<ReviewLine, 'pieces' | 'feet'>): string => sectionAmountText({ pieces: Number(line.pieces || 0), feet: line.feet || 0 }) || 'No pieces or feet read';

/** The smallest rectangle the person can mark, as a fraction of each side of the photo. */
export const MARK_MIN = 0.12;

const within = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** The marked rectangle dragged as a whole by a fraction of the photo, kept inside it. */
export function moveRegion(start: ScanBox, dx: number, dy: number): ScanBox {
  return { ...start, x: within(start.x + dx, 0, 1 - start.width), y: within(start.y + dy, 0, 1 - start.height) };
}

/** The marked rectangle with one corner dragged; the opposite corner stays where it is. */
export function resizeRegion(start: ScanBox, corner: 'tl' | 'tr' | 'bl' | 'br', dx: number, dy: number): ScanBox {
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  const left = corner === 'tl' || corner === 'bl' ? within(start.x + dx, 0, right - MARK_MIN) : start.x;
  const top = corner === 'tl' || corner === 'tr' ? within(start.y + dy, 0, bottom - MARK_MIN) : start.y;
  const newRight = corner === 'tr' || corner === 'br' ? within(right + dx, left + MARK_MIN, 1) : right;
  const newBottom = corner === 'bl' || corner === 'br' ? within(bottom + dy, top + MARK_MIN, 1) : bottom;
  return { x: left, y: top, width: newRight - left, height: newBottom - top };
}

/** Where a box sits on an image shown with resizeMode "contain" inside a view. */
export function boxLayout(box: ScanBox, image: { width: number; height: number }, view: { width: number; height: number }) {
  const scale = Math.min(view.width / image.width, view.height / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  const left = (view.width - width) / 2;
  const top = (view.height - height) / 2;
  return { left: left + box.x * width, top: top + box.y * height, width: box.width * width, height: box.height * height };
}

const SKU = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A SKU from the item name (ASCII letters and digits), unique among the shop's SKUs. */
export function suggestSku(name: string, existing: string[]): string {
  const taken = new Set(existing.map((sku) => sku.toUpperCase()));
  const words = name.normalize('NFKD').replace(/[^A-Za-z0-9 ]+/g, ' ').trim().toUpperCase().split(/\s+/).filter(Boolean);
  const stem = (words.length > 1 ? words.slice(0, 3).map((word) => word.slice(0, 4)).join('-') : words[0]?.slice(0, 10)) || 'ITEM';
  if (!taken.has(stem) && SKU.test(stem)) return stem;
  for (let n = 1; ; n++) {
    const candidate = `${stem}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Shop products in the order to offer for a line: the reader's candidates first, then the rest by name. */
export function productChoices<T extends ScanProduct>(line: ReviewLine, products: T[], search: string): T[] {
  const active = products.filter((product) => product.status !== 'INACTIVE');
  const query = search.trim().toLowerCase();
  if (query) return active.filter((product) => product.name.toLowerCase().includes(query) || product.sku.toLowerCase().includes(query)).slice(0, 30);
  const ranked = line.scanned.candidates.map((candidate) => active.find((product) => product.id === candidate.productId)).filter((product): product is T => Boolean(product));
  return ranked.length ? ranked : [...active].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 30);
}

/**
 * The names to remember from a reviewed bill, so the next scan matches them:
 * every kept line with a product, except one whose exact product name or SKU
 * was written and kept. A pack or box option is remembered only when the bill
 * wrote no unit (the name itself meant the pack).
 */
export function learnedAliasesFrom(lines: ReviewLine[]): LearnedAlias[] {
  return lines.flatMap((line) => {
    if (!line.included || !line.productId) return [];
    const written = (line.scanned.name || line.scanned.text).trim();
    if (!written) return [];
    const kept = line.scanned.match?.productId === line.productId && (line.scanned.match.optionId ?? null) === (line.optionId ?? null);
    if (kept && (line.scanned.match?.source === 'exact' || line.scanned.match?.source === 'name')) return [];
    return [{ written, productId: line.productId, sellingOptionId: line.scanned.unit ? null : line.optionId ?? null }];
  });
}

/** The names that still fit the bill being saved: their product (and option) is still on it. */
export function aliasesStillOnBill(learned: LearnedAlias[], items: Array<{ productId: string; sellingOptionId?: string; sections?: ReadonlyArray<{ productId: string }> }>): LearnedAlias[] {
  return learned.filter((alias) => items.some((item) => item.sections?.some((row) => row.productId === alias.productId) || item.productId === alias.productId && (!alias.sellingOptionId || item.sellingOptionId === alias.sellingOptionId)));
}
