import { aluminiumAccount, aluminiumNameKey, billAccountMovements, bundleSections, bundlesError, bundlesKg, cleanAluminiumName, DEFAULT_PIECE_LENGTH_FEET, feetError, feetText, finishNameError, finishRateError, finishStockId, finishStockName, finishStockSku, indiaDayOf, isAluminium, isAluminiumSection, isFinishStock, isManualStockMovement, lineSectionError, NO_SECTIONS_MESSAGE, OLD_ALUMINIUM_BILL_MESSAGE, pieceCountError, pieceLengthError, pieceLengthOf, piecesAndFeet, piecesFeetText, piecesOfLengthText, returnSectionsError, SECTION_LINE_MESSAGE, SECTION_UNIT, sectionFeet, sectionProductError, SECTIONS_MAX, SECTIONS_ON_FINISH_ONLY_MESSAGE, type AluminiumAccount, type AluminiumFinishChange, type AluminiumFinishRecord, type LineSection } from '@invento/shared';

import type { InventoryRecord, ProductRecord, PurchaseRecord, SaleRecord } from './api';
import type { OfflineSnapshot } from './offline-model';

// Aluminium sections on the phone: the server's rules (apps/api/src/aluminium
// and ProductsService.sectionFields) for work done offline and for shops kept
// only on this device. The arithmetic itself is shared with the server.

const refuse = (message: string, status: number) => Object.assign(new Error(message), { status });

type Value = string | number | null | undefined;
/** A section listed under an aluminium line of a saved bill: named, with pieces and cut feet, and no weight or price of its own. */
export type BillSection = { productId: string; name: string; pieces: number; feet: string | number; lengthFeet: string | number; stockFeet: string | number; returnedFeet?: string | number };
/** A section as it is sent under an aluminium line. */
export type SectionRequest = { productId: string; pieces?: number; feet?: string; lengthFeet?: string };
/** A bundle of a saved purchase line: what it weighed and the sections in it. */
export type BillBundle = { kg: string | number; sections: Omit<BillSection, 'stockFeet' | 'returnedFeet'>[] };
/** A bundle as it is sent on a purchase line, in place of the line's sections. */
export type BundleRequest = { kg: string; sections: SectionRequest[] };
type AluminiumProduct = { id: string; name?: string; status?: string; finishId?: string | null; section?: string | null; pieceLengthFeet?: string | number | null };
const numberText = (value: number) => String(Number(value.toFixed(3)));

/** What a section is called under its finish's line: "3 Track Top". */
export const sectionLabel = (product: AluminiumProduct | undefined) => product?.section || product?.name || 'Section';

/**
 * Checks the sections of a bill line and works out the feet each one moves, as
 * the server does (apps/api/src/common/bill-sections.ts): a finish needs at
 * least one, any other product has none, and a section is never a line itself.
 */
export function billSections(line: { productId: string; quantity?: string; sections?: readonly SectionRequest[]; bundles?: readonly BundleRequest[] }, product: AluminiumProduct, products: readonly { id: string }[]): BillSection[] {
  if (line.bundles) {
    const problem = line.sections ? 'send either bundles or sections.' : isFinishStock(product) ? bundlesError(line.bundles, line.quantity) : SECTIONS_ON_FINISH_ONLY_MESSAGE;
    if (problem) throw new Error(`${product.name}: ${problem}`);
  }
  const rows: readonly LineSection[] = line.bundles ? bundleSections(line.bundles, (id) => ownLength(id, products)) : line.sections ?? [];
  if (isAluminiumSection(product)) throw new Error(SECTION_LINE_MESSAGE);
  if (!isFinishStock(product)) {
    if (rows.length) throw new Error(`${product.name}: ${SECTIONS_ON_FINISH_ONLY_MESSAGE}`);
    return [];
  }
  if (!rows.length) throw new Error(`${product.name}: ${NO_SECTIONS_MESSAGE}`);
  if (rows.length > SECTIONS_MAX) throw new Error(`${product.name}: at most ${SECTIONS_MAX} sections on one line.`);
  const seen = new Set<string>();
  return rows.map((row) => {
    const section = products.find((entry) => entry.id === row.productId) as AluminiumProduct | undefined;
    if (!section) throw new Error('A section on this bill is not on this device.');
    if (!isAluminiumSection(section) || section.finishId !== product.finishId) throw new Error(`${section.name} is not a section of ${product.name}.`);
    if (section.status !== 'ACTIVE') throw new Error(`Section ${section.name} is not active.`);
    if (seen.has(section.id)) throw new Error(`${section.name} is listed twice under ${product.name}: combine it into one row.`);
    seen.add(section.id);
    const problem = lineSectionError(row);
    if (problem) throw new Error(`${section.name}: ${problem}`);
    const length = pieceLengthOf(row.lengthFeet ?? section.pieceLengthFeet);
    return { productId: section.id, name: sectionLabel(section), pieces: row.pieces ?? 0, feet: feetText(row.feet ?? 0), lengthFeet: feetText(length), stockFeet: numberText(sectionFeet(row.pieces, row.feet, length)) };
  });
}

const ownLength = (id: string, products: readonly { id: string }[]) => (products.find((entry) => entry.id === id) as AluminiumProduct | undefined)?.pieceLengthFeet;
/** The bundles kept with a purchase line, with their sections named, as the server keeps them; one bundle is the line itself. */
export const billBundles = (bundles: readonly BundleRequest[] | undefined, products: readonly { id: string }[]): BillBundle[] | undefined =>
  (bundles?.length ?? 0) < 2 ? undefined : bundles!.map((bundle) => ({ kg: bundle.kg, sections: bundle.sections.map((row) => ({ productId: row.productId, name: sectionLabel(products.find((entry) => entry.id === row.productId) as AluminiumProduct | undefined), pieces: row.pieces ?? 0, feet: feetText(row.feet ?? 0), lengthFeet: feetText(pieceLengthOf(row.lengthFeet ?? ownLength(row.productId, products))) })) }));

/** The feet the sections of some lines move in all, per section; rows with neither pieces nor feet move nothing. */
export function sectionStock(lines: readonly { sections?: readonly { productId: string; stockFeet: string | number }[] | null }[]): Map<string, number> {
  const feet = new Map<string, number>();
  for (const line of lines) for (const row of line.sections ?? []) feet.set(row.productId, Number(((feet.get(row.productId) ?? 0) + Number(row.stockFeet)).toFixed(3)));
  return new Map([...feet].filter(([, value]) => value !== 0));
}

/** What each section of a line still holds after its returns, in feet. */
export function sectionsLeft(sections: readonly BillSection[]): { productId: string; name: string; lengthFeet: string | number; feetLeft: number }[] {
  return sections.map((row) => ({ productId: row.productId, name: row.name, lengthFeet: row.lengthFeet, feetLeft: Math.max(0, Number((Number(row.stockFeet) - Number(row.returnedFeet ?? 0)).toFixed(3))) }));
}

/**
 * The section rows that come back with a return of an aluminium line: as given,
 * each within what it still has; or all that is left when the whole line comes
 * back and none are given (the server's returnedSections rules).
 */
export function returnedSections(line: { sections?: readonly BillSection[] | null }, given: readonly SectionRequest[] | undefined, wholeLine: boolean): BillSection[] {
  const sold = line.sections ?? [];
  if (!sold.length) {
    if (given?.length) throw new Error(SECTIONS_ON_FINISH_ONLY_MESSAGE);
    return [];
  }
  const row = (productId: string, pieces: number, feet: string | number): BillSection => {
    const own = sold.find((entry) => entry.productId === productId);
    const length = pieceLengthOf(own?.lengthFeet);
    return { productId, name: own?.name ?? 'Section', pieces, feet: feetText(feet), lengthFeet: feetText(length), stockFeet: numberText(sectionFeet(pieces, feet, length)) };
  };
  if (given === undefined) {
    if (!wholeLine) return [];
    return sectionsLeft(sold).filter((entry) => entry.feetLeft > 0).map((entry) => {
      const rest = piecesAndFeet(entry.feetLeft, entry.lengthFeet);
      return row(entry.productId, rest.pieces, rest.feet);
    });
  }
  const problem = given.map((entry) => lineSectionError({ ...entry, lengthFeet: undefined })).find(Boolean);
  if (problem) throw new Error(problem);
  const rows = given.filter((entry) => entry.pieces || Number(entry.feet ?? 0)).map((entry) => row(entry.productId, entry.pieces ?? 0, entry.feet ?? 0));
  const wrong = returnSectionsError(sold, sold.map((entry) => ({ productId: entry.productId, stockFeet: entry.returnedFeet ?? 0 })), rows.map((entry) => ({ ...entry, stockFeet: Number(entry.stockFeet) })));
  if (wrong) throw new Error(wrong);
  return rows;
}

/** A line's sections with what a return just took back added to what came back before. */
export function withReturnedFeet(sections: readonly BillSection[] | null | undefined, back: readonly BillSection[]): BillSection[] | undefined {
  return sections?.map((row) => {
    const returned = back.find((entry) => entry.productId === row.productId);
    return returned ? { ...row, returnedFeet: numberText(Number(row.returnedFeet ?? 0) + Number(returned.stockFeet)) } : row;
  });
}

/** Whether a bill is from before aluminium was weighed per finish (a line directly on a section). It can only be viewed. */
export const isOldAluminiumBill = (bill: { items: readonly { productId: string }[] }, products: readonly { id: string }[]) =>
  bill.items.some((line) => isAluminiumSection(products.find((entry) => entry.id === line.productId) as AluminiumProduct | undefined));
export function assertNotOldAluminiumBill(bill: { items: readonly { productId: string }[] }, products: readonly { id: string }[]) {
  if (isOldAluminiumBill(bill, products)) throw refuse(OLD_ALUMINIUM_BILL_MESSAGE, 409);
}

type SectionInput = { finishId?: string | null; section?: string | null; pieceLengthFeet?: string | number | null };
/**
 * The aluminium fields of a product being saved, checked as the server does:
 * a section is stocked in feet with its full length, one product per section
 * and finish, and no price of its own; a finish's own KG product keeps its
 * name, unit, price and status, which change on the Aluminium screen.
 * `product` is the record with the change applied, `given` the change itself.
 */
export function sectionFields(product: SectionInput & { id: string; unit: string; sellingOptions?: readonly unknown[] | null }, given: SectionInput & Record<string, unknown>, finishes: readonly AluminiumFinishRecord[], products: readonly { id: string }[]): Partial<ProductRecord> {
  const before = (products as ProductRecord[]).find((other) => other.id === product.id);
  if (before && isFinishStock(before)) {
    const changed = (given.finishId !== undefined && (given.finishId || null) !== before.finishId) || !!given.section?.trim() || (given.unit !== undefined && given.unit !== before.unit) || !!(given.sellingOptions as unknown[] | undefined)?.length || given.status === 'INACTIVE' || (given.name !== undefined && String(given.name).trim() !== before.name);
    if (changed) throw refuse(`${before.name} holds the weighed stock of this finish. Change the finish's name, rate or status on the Aluminium screen.`, 409);
    return { finishId: before.finishId, section: null, pieceLengthFeet: null, usesFinishRate: true, sellingPrice: before.sellingPrice, status: before.status };
  }
  if (!product.finishId) {
    if (given.section?.trim()) throw refuse('Choose the finish of this aluminium section.', 400);
    return given.finishId !== undefined || given.section !== undefined || given.pieceLengthFeet !== undefined ? { finishId: null, section: null, pieceLengthFeet: null, usesFinishRate: false } : {};
  }
  const problem = sectionProductError(product) || pieceLengthError(String(product.pieceLengthFeet ?? ''));
  if (problem) throw refuse(problem, 400);
  const finish = finishes.find((entry) => entry.id === product.finishId);
  if (!finish) throw refuse('Finish not found. Reload the finishes and choose one.', 404);
  const section = cleanAluminiumName(product.section!);
  const same = (products as ProductRecord[]).find((other) => other.id !== product.id && other.finishId === finish.id && !!other.section && aluminiumNameKey(other.section) === aluminiumNameKey(section));
  if (same) throw refuse(`${section} in ${finish.name} already exists${same.status === 'INACTIVE' ? ', but it is inactive. Reactivate it instead' : ''}.`, 409);
  return { finishId: finish.id, section, pieceLengthFeet: feetText(pieceLengthOf(product.pieceLengthFeet)), usesFinishRate: false };
}

/** A finish's own KG product in a shop kept only on this device, with a stock row so it can be billed straight away. */
function addFinishStock(snapshot: OfflineSnapshot, finish: AluminiumFinishRecord, now: string, from: { quantity: number; purchasePrice: string; gstRate: string; hsnCode: string | null }) {
  const id = finishStockId(finish.id);
  const sku = finishStockSku(finish.name, new Set((snapshot.products as ProductRecord[]).map((product) => product.sku)));
  snapshot.products.push({ id, name: finishStockName(finish.name), sku, category: 'Aluminium', unit: 'KG', gstRate: from.gstRate, hsnCode: from.hsnCode, purchasePrice: from.purchasePrice, sellingPrice: finish.sellingRate, minimumStock: '0', sellingOptions: [], piecesPerUnit: null, finishId: finish.id, section: null, pieceLengthFeet: null, usesFinishRate: true, status: finish.status, revision: 1, createdAt: now, updatedAt: now } as OfflineSnapshot['products'][number]);
  snapshot.inventory.push({ productId: id, quantity: from.quantity, createdAt: now, updatedAt: now });
}

/**
 * Brings a device-only shop from before aluminium was weighed per finish up to
 * date, as the server's migration does: the kg of a finish's sections become
 * the finish's stock, and a section's pieces become feet. Returns whether
 * anything changed.
 */
export function upgradeLocalAluminium(snapshot: OfflineSnapshot, now: string): boolean {
  const products = snapshot.products as ProductRecord[];
  const old = (snapshot.aluminiumFinishes ?? []).filter((finish) => !products.some((product) => product.finishId === finish.id && !product.section));
  for (const finish of old) {
    const sections = products.filter((product) => product.finishId === finish.id && product.section);
    const highest = (key: 'gstRate' | 'purchasePrice') => sections.reduce((most, product) => Math.max(most, Number(product[key] ?? 0)), 0).toFixed(2);
    let kg = 0;
    for (const section of sections) {
      Object.assign(section, { unit: SECTION_UNIT, pieceLengthFeet: String(DEFAULT_PIECE_LENGTH_FEET), usesFinishRate: false, minimumStock: '0' });
      type OldMovement = { productId?: string; product?: { id: string }; quantity: string | number; balanceAfter: string | number; pieceCount?: number | null; pieceBalanceAfter?: number | null };
      for (const entry of (snapshot.inventoryActivity ?? []) as unknown as OldMovement[]) {
        if ((entry.productId ?? entry.product?.id) !== section.id) continue;
        Object.assign(entry, { quantity: (entry.pieceCount ?? 0) * DEFAULT_PIECE_LENGTH_FEET, balanceAfter: (entry.pieceBalanceAfter ?? 0) * DEFAULT_PIECE_LENGTH_FEET });
        delete entry.pieceCount; delete entry.pieceBalanceAfter;
      }
      const stock = snapshot.inventory.find((row) => row.productId === section.id) as (InventoryRecord & { pieceCount?: number | null }) | undefined;
      if (!stock) continue;
      kg += Number(stock.quantity);
      stock.quantity = (stock.pieceCount ?? 0) * DEFAULT_PIECE_LENGTH_FEET;
      delete stock.pieceCount;
    }
    addFinishStock(snapshot, finish, now, { quantity: Number(kg.toFixed(3)), purchasePrice: highest('purchasePrice'), gstRate: highest('gstRate'), hsnCode: sections.find((product) => product.hsnCode)?.hsnCode ?? null });
  }
  return old.length > 0;
}

function assertNameFree(finishes: readonly AluminiumFinishRecord[], name: string) {
  const same = finishes.find((finish) => aluminiumNameKey(finish.name) === aluminiumNameKey(name));
  if (same) throw refuse(`You already have a finish called ${same.name}${same.status === 'INACTIVE' ? '. It is inactive; reactivate it instead' : ''}.`, 409);
}

/** Adds a finish to a shop kept only on this device. The same id adds it once. */
export function createLocalFinish(snapshot: OfflineSnapshot, input: { id?: string; name: string; sellingRate: string; sortOrder?: number }, newId: () => string, now: string): AluminiumFinishRecord {
  const problem = finishNameError(input.name) || finishRateError(input.sellingRate);
  if (problem) throw refuse(problem, 400);
  const finishes = (snapshot.aluminiumFinishes ??= []);
  const repeated = finishes.find((finish) => finish.id === input.id);
  if (repeated) return repeated;
  const name = cleanAluminiumName(input.name);
  assertNameFree(finishes, name);
  const finish: AluminiumFinishRecord = { id: input.id ?? newId(), name, sellingRate: Number(input.sellingRate).toFixed(2), sortOrder: input.sortOrder ?? finishes.reduce((last, entry) => Math.max(last, entry.sortOrder + 1), 0), status: 'ACTIVE', revision: 1 };
  finishes.push(finish);
  addFinishStock(snapshot, finish, now, { quantity: 0, purchasePrice: '0.00', gstRate: '0', hsnCode: null });
  return finish;
}

/** Changes a finish of a shop kept only on this device; its KG product carries the same name, status and rate. */
export function updateLocalFinish(snapshot: OfflineSnapshot, id: string, input: { name?: string; sellingRate?: string; status?: 'ACTIVE' | 'INACTIVE' }, now: string): AluminiumFinishChange {
  const problem = (input.name === undefined ? '' : finishNameError(input.name)) || (input.sellingRate === undefined ? '' : finishRateError(input.sellingRate));
  if (problem) throw refuse(problem, 400);
  const finishes = snapshot.aluminiumFinishes ?? [];
  const finish = finishes.find((entry) => entry.id === id);
  if (!finish) throw refuse('Finish not found.', 404);
  const name = input.name === undefined ? finish.name : cleanAluminiumName(input.name);
  assertNameFree(finishes.filter((entry) => entry.id !== id), name);
  const products = snapshot.products as (ProductRecord & { revision: number; updatedAt: string })[];
  if (input.status === 'INACTIVE' && products.some((product) => product.finishId === id && !!product.section && product.status === 'ACTIVE')) throw refuse(`${finish.name} still has active sections. Deactivate them first.`, 409);
  Object.assign(finish, { name, revision: finish.revision + 1, ...(input.status ? { status: input.status } : {}), ...(input.sellingRate === undefined ? {} : { sellingRate: Number(input.sellingRate).toFixed(2) }) });
  const own = products.find((product) => product.finishId === id && !product.section);
  if (own && (own.name !== finishStockName(finish.name) || own.status !== finish.status)) Object.assign(own, { name: finishStockName(finish.name), status: finish.status, revision: own.revision + 1, updatedAt: now });
  const repriced = input.sellingRate === undefined ? [] : products.filter((product) => product.finishId === id && product.usesFinishRate && Number(product.sellingPrice) !== Number(finish.sellingRate));
  for (const product of repriced) Object.assign(product, { sellingPrice: finish.sellingRate, revision: product.revision + 1, updatedAt: now });
  return { ...finish, repriced: repriced.map((product) => ({ id: product.id, revision: product.revision })) };
}

/** The aluminium account of a shop kept only on this device, from its own bills and stock history. */
export function localAluminiumAccount(snapshot: OfflineSnapshot, range: { from: string; to: string }): AluminiumAccount {
  const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
  if (!isDay(range.from) || !isDay(range.to)) throw refuse('Choose valid dates.', 400);
  if (range.from > range.to) throw refuse('The first date cannot be after the last date.', 400);
  return aluminiumAccount({
    ...range,
    finishes: snapshot.aluminiumFinishes ?? [],
    products: (snapshot.products as ProductRecord[]).filter(isAluminium),
    stock: snapshot.inventory,
    movements: [
      ...(snapshot.sales as SaleRecord[]).flatMap((sale) => billAccountMovements('sale', { ...sale, date: sale.saleDate })),
      ...(snapshot.purchases as PurchaseRecord[]).flatMap((purchase) => billAccountMovements('purchase', { ...purchase, date: purchase.purchaseDate })),
      ...snapshot.inventoryActivity.filter((entry) => isManualStockMovement(entry.type, entry.note)).map((entry) => ({ productId: entry.productId ?? entry.product.id, day: indiaDayOf(entry.createdAt), kind: 'adjusted' as const, quantity: entry.quantity })),
    ],
    access: { cost: true, sales: true },
  });
}

// ------------------------------------------------------------ sections on forms

/** A section row as typed on a form. */
export type SectionDraft = { productId: string; pieces: string; feet: string; /** Full length of a piece when it differs from the section's own (purchases). */ lengthFeet?: string };
export const newSectionDraft = (productId: string): SectionDraft => ({ productId, pieces: '', feet: '' });

/** What is wrong with a typed section row, or ''. A row may be left without pieces or feet: it is then only named. */
export const sectionDraftError = (row: SectionDraft): string => pieceCountError(row.pieces, true) || feetError(row.feet) || pieceLengthError(row.lengthFeet ?? '');

/** What is wrong with the sections typed under a line, or ''. Only an aluminium finish has sections. */
export function lineSectionsError(product: SectionInput | undefined, rows: readonly SectionDraft[] | undefined): string {
  if (!isFinishStock(product)) return '';
  if (!rows?.length) return 'Add at least one section.';
  return rows.map(sectionDraftError).find(Boolean) ?? '';
}

/** The sections to send for a bill line; nothing for other products. */
export function sectionsInput(product: SectionInput | undefined, rows: readonly SectionDraft[] | undefined): { sections?: SectionRequest[] } {
  if (!isFinishStock(product) || !rows) return {};
  return { sections: rows.map((row) => ({ productId: row.productId, ...(row.pieces.trim() ? { pieces: Number(row.pieces) } : {}), ...(Number(row.feet) ? { feet: feetText(row.feet) } : {}), ...(row.lengthFeet?.trim() ? { lengthFeet: feetText(row.lengthFeet) } : {}) })) };
}

/** A saved line's sections as form rows; the length is kept when it is not the section's own. */
export const sectionDrafts = (sections: readonly (Pick<BillSection, 'productId' | 'pieces' | 'feet'> & { lengthFeet?: Value })[] | null | undefined, products: readonly { id: string }[] = []): SectionDraft[] =>
  (sections ?? []).map((row) => {
    const own = products.find((product) => product.id === row.productId) as AluminiumProduct | undefined;
    const length = row.lengthFeet != null && own && pieceLengthOf(row.lengthFeet) !== pieceLengthOf(own.pieceLengthFeet) ? feetText(row.lengthFeet) : undefined;
    return { productId: row.productId, pieces: row.pieces ? String(row.pieces) : '', feet: Number(row.feet) ? feetText(row.feet) : '', ...(length ? { lengthFeet: length } : {}) };
  });

/** A bundle as typed on a purchase form. */
export type BundleDraft = { kg: string; sections: SectionDraft[] };
/** What is typed under an aluminium line: its sections, or its bundles when a purchase came in more than one. */
export type WeighedDraft = { sections?: SectionDraft[]; bundles?: BundleDraft[] };
/** The kg typed in all bundles together, which is the line's quantity. */
export const bundleDraftsKg = (bundles: readonly BundleDraft[]): string => (bundles.some((bundle) => Number(bundle.kg) > 0) ? bundlesKg(bundles) : '');
/** What is wrong inside one typed bundle, or ''. */
export const bundleDraftError = (bundle: BundleDraft): string => (Number(bundle.kg) > 0 ? lineSectionsError({ finishId: 'any' }, bundle.sections) : 'Enter the weight of this bundle.');
/** What is wrong with the sections or bundles typed under a line, or ''. */
export function weighedError(product: SectionInput | undefined, typed: WeighedDraft): string {
  if (!isFinishStock(product) || !typed.bundles) return lineSectionsError(product, typed.sections);
  const index = typed.bundles.findIndex(bundleDraftError);
  return index < 0 ? '' : `Bundle ${index + 1}: ${bundleDraftError(typed.bundles[index])}`;
}
/** The sections or bundles to send for a purchase line; nothing for other products. */
export function weighedInput(product: SectionInput | undefined, typed: WeighedDraft): { sections?: SectionRequest[]; bundles?: BundleRequest[] } {
  if (!isFinishStock(product) || !typed.bundles) return sectionsInput(product, typed.sections);
  return { bundles: typed.bundles.map((bundle) => ({ kg: String(Number(bundle.kg)), sections: sectionsInput(product, bundle.sections).sections! })) };
}
/** A saved purchase line's sections or bundles as form rows. */
export const weighedDrafts = (line: { sections?: readonly BillSection[] | null; bundles?: readonly BillBundle[] | null }, products: readonly { id: string }[] = []): WeighedDraft =>
  line.bundles?.length ? { bundles: line.bundles.map((bundle) => ({ kg: String(Number(bundle.kg)), sections: sectionDrafts(bundle.sections, products) })) }
  : line.sections?.length ? { sections: sectionDrafts(line.sections, products) } : {};

/** Says when a sale takes more of a section than is in stock. It is a warning only: pieces and cut feet are approximate. */
export function sectionShortWarning(row: SectionDraft, product: AluminiumProduct | undefined, stockFeet: Value, heldFeet = 0): string {
  if (sectionDraftError(row)) return '';
  const length = pieceLengthOf(product?.pieceLengthFeet);
  const wanted = sectionFeet(Number(row.pieces || 0), row.feet.trim() || 0, pieceLengthOf(row.lengthFeet?.trim() || length));
  const have = Number(stockFeet ?? 0) + heldFeet;
  if (wanted <= 0 || wanted <= have + 1e-9) return '';
  const left = piecesAndFeet(Math.max(0, have), length);
  return `Only ${piecesFeetText(left.pieces, left.feet)} in stock. You can still save.`;
}

/** "12 pcs", "8 pcs + 5 ft", "5 pcs of 14 ft", or '' for a section that is only named. */
export const sectionAmountText = (row: Pick<LineSection, 'pieces' | 'feet' | 'lengthFeet'>): string => (row.pieces || Number(row.feet ?? 0) ? piecesOfLengthText(row.pieces, row.feet, row.lengthFeet) : '');

/** What a bill can list: sections are named under their finish, so they are left out. */
export const billableProducts = <T extends { id: string }>(products: readonly T[]): T[] => products.filter((product) => !isAluminiumSection(product as AluminiumProduct));

/** The line to start a bill with for a product: a section opens its finish with that section named. */
export function billStart(productId: string, products: readonly { id: string }[]): { productId: string; sections?: SectionDraft[] } | null {
  const list = products as readonly (AluminiumProduct & { id: string })[];
  const product = list.find((entry) => entry.id === productId);
  if (!product) return null;
  if (!isAluminiumSection(product)) return { productId };
  const finish = list.find((entry) => isFinishStock(entry) && entry.finishId === product.finishId);
  return finish ? { productId: finish.id, sections: [newSectionDraft(productId)] } : null;
}

/** What a section's sub-row shows. */
export type SectionText = Pick<BillSection, 'productId' | 'name' | 'pieces' | 'feet'> & { lengthFeet?: Value };

/** Typed rows shown the way a saved bill shows them, for the review step. */
export const typedSections = (rows: readonly SectionDraft[] | undefined, products: readonly { id: string }[]): SectionText[] | undefined =>
  rows?.map((row) => {
    const section = (products as readonly (AluminiumProduct & { id: string })[]).find((product) => product.id === row.productId);
    return { productId: row.productId, name: sectionLabel(section), pieces: Number(row.pieces) || 0, feet: row.feet || 0, lengthFeet: row.lengthFeet?.trim() || section?.pieceLengthFeet };
  });

/** What is listed under an aluminium line of a bill: its sections, or each bundle with its weight and its own. */
export type WeighedText = { sections?: readonly SectionText[] | null; bundles?: readonly { kg: string | number; sections: readonly SectionText[] }[] | null };
export const weighedGroups = (line: WeighedText): { title: string; sections: readonly SectionText[] }[] =>
  line.bundles?.length ? line.bundles.map((bundle, index) => ({ title: `Bundle ${index + 1} · ${Number(bundle.kg)} kg`, sections: bundle.sections }))
  : line.sections?.length ? [{ title: '', sections: line.sections }] : [];
/** The same as plain lines of text, for a shared or printed bill. */
export const weighedLines = (line: WeighedText): { text: string; title: boolean }[] =>
  weighedGroups(line).flatMap((group) => [...(group.title ? [{ text: group.title, title: true }] : []), ...group.sections.map((row) => ({ text: [row.name, sectionAmountText(row)].filter(Boolean).join(' · '), title: false }))]);
/** What is typed under a line, shown the way a saved bill shows it. */
export const typedWeighed = (typed: WeighedDraft, products: readonly { id: string }[]): WeighedText =>
  typed.bundles ? { bundles: typed.bundles.map((bundle) => ({ kg: bundle.kg, sections: typedSections(bundle.sections, products)! })) } : { sections: typedSections(typed.sections, products) };
