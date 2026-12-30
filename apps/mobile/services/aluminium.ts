import { aluminiumAccount, aluminiumNameKey, billAccountMovements, cleanAluminiumName, finishNameError, finishRateError, indiaDayOf, isAluminiumSection, isManualStockMovement, noPieceCountMessage, pieceCountError, piecesText, sectionProductError, type AluminiumAccount, type AluminiumFinishChange, type AluminiumFinishRecord } from '@invento/shared';

import type { InventoryRecord, ProductRecord, PurchaseRecord, SaleRecord } from './api';
import type { OfflineSnapshot } from './offline-model';

// Aluminium sections on the phone: the server's rules (apps/api/src/aluminium
// and ProductsService.sectionFields) for work done offline and for shops kept
// only on this device. The arithmetic itself is shared with the server.

const refuse = (message: string, status: number) => Object.assign(new Error(message), { status });

/** Adds pieces (negative takes them out) to a stock row; undefined means they were not recorded and nothing changes. */
export function movePieces(stock: InventoryRecord, pieces: number | undefined): number | undefined {
  if (pieces === undefined) return undefined;
  stock.pieceCount = (stock.pieceCount ?? 0) + pieces;
  return stock.pieceCount;
}

/** The pieces a completed bill without returns holds per product. */
export function billPieces(items: readonly { productId: string; pieceCount?: number | null }[]): Map<string, number> {
  const pieces = new Map<string, number>();
  for (const item of items) if (item.pieceCount) pieces.set(item.productId, (pieces.get(item.productId) ?? 0) + item.pieceCount);
  return pieces;
}

type SectionInput = { finishId?: string | null; section?: string | null; usesFinishRate?: boolean };
/**
 * The aluminium fields of a product being saved, checked as the server does:
 * kg only, no selling options, one product per section and finish, and the
 * finish's rate as the price when the section follows it. `product` is the
 * record with the change applied, `given` the change itself.
 */
export function sectionFields(product: SectionInput & { id: string; unit: string; sellingOptions?: readonly unknown[] | null }, given: SectionInput, finishes: readonly AluminiumFinishRecord[], products: readonly { id: string }[]): Partial<ProductRecord> {
  if (!product.finishId) {
    if (given.section?.trim()) throw refuse('Choose the finish of this aluminium section.', 400);
    return given.finishId !== undefined || given.section !== undefined || given.usesFinishRate !== undefined ? { finishId: null, section: null, usesFinishRate: false } : {};
  }
  const problem = sectionProductError(product);
  if (problem) throw refuse(problem, 400);
  const finish = finishes.find((entry) => entry.id === product.finishId);
  if (!finish) throw refuse('Finish not found. Reload the finishes and choose one.', 404);
  const section = cleanAluminiumName(product.section!);
  const same = (products as ProductRecord[]).find((other) => other.id !== product.id && other.finishId === finish.id && aluminiumNameKey(other.section ?? '') === aluminiumNameKey(section));
  if (same) throw refuse(`${section} in ${finish.name} already exists${same.status === 'INACTIVE' ? ', but it is inactive. Reactivate it instead' : ''}.`, 409);
  return { finishId: finish.id, section, usesFinishRate: !!product.usesFinishRate, ...(product.usesFinishRate ? { sellingPrice: finish.sellingRate } : {}) };
}

function assertNameFree(finishes: readonly AluminiumFinishRecord[], name: string) {
  const same = finishes.find((finish) => aluminiumNameKey(finish.name) === aluminiumNameKey(name));
  if (same) throw refuse(`You already have a finish called ${same.name}${same.status === 'INACTIVE' ? '. It is inactive; reactivate it instead' : ''}.`, 409);
}

/** Adds a finish to a shop kept only on this device. The same id adds it once. */
export function createLocalFinish(snapshot: OfflineSnapshot, input: { id?: string; name: string; sellingRate: string; sortOrder?: number }, newId: () => string): AluminiumFinishRecord {
  const problem = finishNameError(input.name) || finishRateError(input.sellingRate);
  if (problem) throw refuse(problem, 400);
  const finishes = (snapshot.aluminiumFinishes ??= []);
  const repeated = finishes.find((finish) => finish.id === input.id);
  if (repeated) return repeated;
  const name = cleanAluminiumName(input.name);
  assertNameFree(finishes, name);
  const finish: AluminiumFinishRecord = { id: input.id ?? newId(), name, sellingRate: Number(input.sellingRate).toFixed(2), sortOrder: input.sortOrder ?? finishes.reduce((last, entry) => Math.max(last, entry.sortOrder + 1), 0), status: 'ACTIVE', revision: 1 };
  finishes.push(finish);
  return finish;
}

/** Changes a finish of a shop kept only on this device; a new rate reprices the sections that follow it. */
export function updateLocalFinish(snapshot: OfflineSnapshot, id: string, input: { name?: string; sellingRate?: string; status?: 'ACTIVE' | 'INACTIVE' }, now: string): AluminiumFinishChange {
  const problem = (input.name === undefined ? '' : finishNameError(input.name)) || (input.sellingRate === undefined ? '' : finishRateError(input.sellingRate));
  if (problem) throw refuse(problem, 400);
  const finishes = snapshot.aluminiumFinishes ?? [];
  const finish = finishes.find((entry) => entry.id === id);
  if (!finish) throw refuse('Finish not found.', 404);
  const name = input.name === undefined ? finish.name : cleanAluminiumName(input.name);
  assertNameFree(finishes.filter((entry) => entry.id !== id), name);
  const products = snapshot.products as (ProductRecord & { revision: number; updatedAt: string })[];
  if (input.status === 'INACTIVE' && products.some((product) => product.finishId === id && product.status === 'ACTIVE')) throw refuse(`${finish.name} still has active sections. Deactivate them first.`, 409);
  Object.assign(finish, { name, revision: finish.revision + 1, ...(input.status ? { status: input.status } : {}), ...(input.sellingRate === undefined ? {} : { sellingRate: Number(input.sellingRate).toFixed(2) }) });
  const repriced = input.sellingRate === undefined ? [] : products.filter((product) => product.finishId === id && product.usesFinishRate && Number(product.sellingPrice) !== Number(finish.sellingRate));
  for (const product of repriced) Object.assign(product, { sellingPrice: finish.sellingRate, revision: product.revision + 1, updatedAt: now });
  return { ...finish, repriced: repriced.map((product) => ({ id: product.id, revision: product.revision })) };
}

/** The kg account of a shop kept only on this device, from its own bills and stock history. */
export function localAluminiumAccount(snapshot: OfflineSnapshot, range: { from: string; to: string }): AluminiumAccount {
  const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
  if (!isDay(range.from) || !isDay(range.to)) throw refuse('Choose valid dates.', 400);
  if (range.from > range.to) throw refuse('The first date cannot be after the last date.', 400);
  return aluminiumAccount({
    ...range,
    finishes: snapshot.aluminiumFinishes ?? [],
    products: (snapshot.products as ProductRecord[]).filter(isAluminiumSection),
    stock: snapshot.inventory,
    movements: [
      ...(snapshot.sales as SaleRecord[]).flatMap((sale) => billAccountMovements('sale', { ...sale, date: sale.saleDate })),
      ...(snapshot.purchases as PurchaseRecord[]).flatMap((purchase) => billAccountMovements('purchase', { ...purchase, date: purchase.purchaseDate })),
      ...snapshot.inventoryActivity.filter((entry) => isManualStockMovement(entry.type, entry.note)).map((entry) => ({ productId: entry.productId ?? entry.product.id, day: indiaDayOf(entry.createdAt), kind: 'adjusted' as const, kg: entry.quantity, pieces: entry.pieceCount })),
    ],
    access: { cost: true, sales: true },
  });
}

/** What is wrong with the pieces typed on a bill line, or ''. Only aluminium sections have pieces. */
export function linePiecesError(product: SectionInput | undefined, typed: string | undefined, optional = false): string {
  return isAluminiumSection(product) ? pieceCountError(typed ?? '', optional) : '';
}

/** The same for a sale, which cannot take more pieces than are in stock (null when they were never counted). */
export function salePiecesError(product: SectionInput & { name: string }, typed: string | undefined, inStock: number | null | undefined): string {
  const problem = linePiecesError(product, typed);
  if (problem || !isAluminiumSection(product) || !Number(typed)) return problem;
  if (inStock === null || inStock === undefined) return noPieceCountMessage(product.name);
  return Number(typed) > inStock ? `Only ${piecesText(inStock)} available.` : '';
}

/** The pieces to send for a bill line; nothing for other products. */
export const linePieces = (product: SectionInput | undefined, typed: string | undefined): { pieceCount?: number } => (isAluminiumSection(product) && typed?.trim() ? { pieceCount: Number(typed) } : {});

/** Pieces in stock per product, for the forms that sell them. */
export const pieceStock = (inventory: readonly InventoryRecord[]): Record<string, number | null> => Object.fromEntries(inventory.map((record) => [record.productId, record.pieceCount ?? null]));
