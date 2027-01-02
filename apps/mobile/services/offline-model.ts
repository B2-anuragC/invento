import { isAluminiumSection, mergeLearnedAliases, type AluminiumFinishRecord, type LearnedAlias, type ProductAliasRecord } from '@invento/shared';
import type { ProductExpectation, StockMovement, TransactionRecord } from './offline-transactions';
import { applyAction, type PlannedAction } from './offline-actions';
import type { AppSession, BusinessDetails, CustomerRecord, InventoryActivityRecord, InventoryRecord, PricingAccess, ProductRecord, SupplierRecord, SaleRecord, PurchaseRecord } from './api';
export type CatalogEntity = 'products' | 'customers' | 'suppliers';
export type LocalRecord = (ProductRecord | CustomerRecord | SupplierRecord) & { revision: number; updatedAt: string; createdAt?: string; syncState?: 'pending' | 'conflict'; };
export type OfflineSnapshot = {
  sales: SaleRecord[]; purchases: PurchaseRecord[];
  // Shop details beyond id and name arrive in newer snapshots; the schema version is unchanged.
  schemaVersion: 1; business: BusinessDetails; access: PricingAccess;
  products: LocalRecord[]; customers: LocalRecord[]; suppliers: LocalRecord[];
  inventory: InventoryRecord[]; inventoryActivity: InventoryActivityRecord[]; downloadedAt: string;
  /** The shop's other names for its products; missing in snapshots from servers before aliases. */
  productAliases?: ProductAliasRecord[];
  /** Aluminium finishes with their rates, always sent whole; missing from servers before aluminium sections. */
  aluminiumFinishes?: AluminiumFinishRecord[];
  /** From the server: send back as `since` to download only what changed (missing from older servers). */
  cursor?: string;
  /** True when the collections hold only records changed since the cursor sent. */
  delta?: boolean;
  /** When this phone last downloaded the whole business (not only changes). */
  fullAt?: string;
};
export type OfflineCommand = {
  operationId: string; entityId: string; entity: CatalogEntity | 'opening-stock' | 'sale' | 'purchase' | 'action'; action: 'create' | 'update';
  baseRevision?: number; payload: Record<string, unknown>; localRecord: LocalRecord | InventoryRecord | TransactionRecord;
  movements?: StockMovement[]; expectations?: ProductExpectation[];
  /** Names confirmed on this bill (from a scan); sent to the server after the bill is saved. */
  learnedAliases?: LearnedAlias[];
  /** For entity 'action': a payment, cancel, return, item edit, stock adjustment or shop setting done on the phone. */
  planned?: PlannedAction;
  /** When the action was done on the phone. */
  queuedAt?: string;
  state: 'pending' | 'conflict'; error?: string; attempts: number; retryAt: number;
};
export type OfflineState = { version: 1 | 2; accessBlocked?: boolean; snapshot: OfflineSnapshot; commands: OfflineCommand[] };
export const offlineScope = (session: AppSession) => `${session.user.id}:${session.businessId}`;
/**
 * The business as this phone shows it: the downloaded copy with the changes
 * still waiting to sync applied. Records are shared with the downloaded copy,
 * not copied (a large shop has tens of thousands): the lists are new, and
 * stock rows, the only records changed in place below, are copied. Code
 * reading a view must not change its records in place.
 */
export function projectOffline(state: OfflineState): OfflineSnapshot {
  const base = state.snapshot;
  const view: OfflineSnapshot = {
    ...base,
    business: { ...base.business }, access: { ...base.access },
    sales: [...base.sales], purchases: [...base.purchases],
    products: [...base.products], customers: [...base.customers], suppliers: [...base.suppliers],
    inventory: base.inventory.map((stock) => ({ ...stock })),
    inventoryActivity: [...base.inventoryActivity],
    ...(base.productAliases ? { productAliases: [...base.productAliases] } : {}),
  };
  for (const command of state.commands) {
    if (isTransactionCommand(command)) {
      // A name learned on a bill still waiting to sync already helps the next scan on this phone.
      if (command.learnedAliases?.length) {
        let next = 0;
        view.productAliases = mergeLearnedAliases(view.productAliases ?? [], command.learnedAliases, state.snapshot.downloadedAt, () => `local_${command.operationId}_${++next}`);
      }
      const kind = command.entity === 'sale' ? 'sales' : 'purchases';
      const record = { ...command.localRecord, syncState: command.state, syncError: command.error } as TransactionRecord;
      // A server commit may already be present after a lost response. Never apply it twice.
      if (view[kind].some((entry) => entry.requestId === record.requestId)) continue;
      if (kind === 'sales') view.sales.push(record as SaleRecord); else view.purchases.push(record as PurchaseRecord);
      for (const movement of command.movements ?? []) {
        const stock = view.inventory.find((entry) => entry.productId === movement.productId);
        const balance = Number(stock?.quantity ?? 0) + movement.quantity;
        if (stock) stock.quantity = balance; else view.inventory.push({ productId: movement.productId, quantity: balance });
        const product = view.products.find((entry) => entry.id === movement.productId) as ProductRecord | undefined;
        if (product) view.inventoryActivity.unshift({ id: `${command.operationId}_${movement.productId}`, productId: product.id, type: command.entity === 'sale' ? 'SALE' : 'PURCHASE', quantity: Math.abs(movement.quantity), balanceAfter: balance, createdAt: 'saleDate' in record ? record.saleDate : record.purchaseDate, note: `Pending sync · ${command.entity}`, product });
      }
    } else if (command.entity === 'action') {
      // A refused action (shown on the Sync screen) no longer changes what the phone shows.
      if (command.planned && command.state === 'pending') applyAction(view, command.planned, command.operationId, command.queuedAt ?? state.snapshot.downloadedAt);
    } else if (command.entity === 'opening-stock') {
      const stock = command.localRecord as InventoryRecord;
      view.inventory = view.inventory.filter((record) => record.productId !== stock.productId).concat(stock);
      const product = view.products.find((record) => record.id === stock.productId) as ProductRecord | undefined;
      if (product) view.inventoryActivity.unshift({ id: command.operationId, productId: stock.productId, type: 'OPENING_STOCK', quantity: stock.quantity, balanceAfter: stock.quantity, createdAt: stock.createdAt ?? '', product });
    } else {
      const record = { ...command.localRecord, syncState: command.state } as LocalRecord;
      view[command.entity as CatalogEntity] = view[command.entity as CatalogEntity].filter((entry) => entry.id !== command.entityId).concat(record);
    }
  }
  if (!view.access.permissions?.includes('pricing.view')) return withoutCosts(view);
  return view;
}
export const isTransactionCommand = (command: OfflineCommand) => command.entity === 'sale' || command.entity === 'purchase';
function dependencies(command: OfflineCommand): string[] {
  if (isTransactionCommand(command)) return [String(command.payload.customerId ?? command.payload.supplierId), ...(command.movements ?? []).map((entry) => entry.productId)];
  if (command.entity === 'opening-stock') return [String(command.payload.productId)];
  if (command.entity === 'action') return [command.entityId, ...(command.planned?.movements ?? []).map((entry) => entry.productId)];
  return [command.entityId];
}
/**
 * Whether `earlier` must reach the server before `later` may be sent.
 * A pending item keeps the queue in order for everything it shares (same record,
 * customer or product), so stock moves in the order it happened. An item that
 * needs attention holds back only what cannot work without it: later changes to
 * the same record, and anything using a record it creates. Otherwise one refused
 * bill would hold every later walk-in bill on the phone indefinitely.
 */
function blocks(earlier: OfflineCommand, later: OfflineCommand) {
  if (earlier.entityId === later.entityId) return true;
  if (earlier.state === 'pending') return dependencies(earlier).some((id) => dependencies(later).includes(id));
  return earlier.action === 'create' && dependencies(later).includes(earlier.entityId);
}
export function nextReadyCommand(state: OfflineState, now: number) {
  return state.commands.find((command, index) => command.state === 'pending' && command.retryAt <= now && !state.commands.slice(0, index).some((earlier) => blocks(earlier, command)));
}
/**
 * The queued items removed when the person discards one: the item itself and,
 * after it, everything that would no longer make sense without it (changes to
 * the same record, and anything using a record it creates), followed through.
 */
export function commandsToDiscard(state: OfflineState, operationId: string): OfflineCommand[] {
  const start = state.commands.findIndex((command) => command.operationId === operationId);
  if (start < 0) return [];
  const removed = [state.commands[start]];
  for (const later of state.commands.slice(start + 1)) {
    if (removed.some((earlier) => earlier.entityId === later.entityId || (earlier.action === 'create' && dependencies(later).includes(earlier.entityId)))) removed.push(later);
  }
  return removed;
}
export function reconcileTransactions(state: OfflineState) {
  state.commands = state.commands.filter((command) => !isTransactionCommand(command) || !(command.entity === 'sale' ? state.snapshot.sales : state.snapshot.purchases).some((record) => record.requestId === command.payload.requestId));
}
export function acknowledgeCommand(state: OfflineState, operationId: string, record: LocalRecord | InventoryRecord) {
  const command = state.commands.find((entry) => entry.operationId === operationId);
  if (!command || isTransactionCommand(command)) return;
  if (command.entity === 'opening-stock') {
    const stock = record as InventoryRecord;
    state.snapshot.inventory = state.snapshot.inventory.filter((entry) => entry.productId !== stock.productId).concat(stock);
    const product = state.snapshot.products.find((entry) => entry.id === stock.productId) as ProductRecord | undefined;
    if (product) state.snapshot.inventoryActivity.unshift({ id: operationId, productId: stock.productId, type: 'OPENING_STOCK', quantity: stock.quantity, balanceAfter: stock.quantity, createdAt: stock.createdAt ?? '', product });
  } else {
    state.snapshot[command.entity as CatalogEntity] = state.snapshot[command.entity as CatalogEntity].filter((entry) => entry.id !== command.entityId).concat(record as LocalRecord);
  }
  state.commands = state.commands.filter((entry) => entry.operationId !== operationId);
}

/** The record lists of a snapshot, merged by id in a change-only download. */
export const SNAPSHOT_COLLECTIONS = ['sales', 'purchases', 'products', 'customers', 'suppliers', 'inventory'] as const;
export type SnapshotCollection = (typeof SNAPSHOT_COLLECTIONS)[number];
export const recordKey = (collection: SnapshotCollection, record: unknown) => String((record as { id?: string; productId?: string })[collection === 'inventory' ? 'productId' : 'id']);

/**
 * Applies a download to the phone's copy. A full download replaces it; a
 * change-only one replaces the records it carries and keeps every other record
 * as the same object, so only changed records are written to the phone.
 */
export function mergeSnapshot(previous: OfflineSnapshot, next: OfflineSnapshot, now = new Date()): OfflineSnapshot {
  const { delta, ...rest } = next;
  if (!delta) return { ...rest, fullAt: now.toISOString() };
  const merged: OfflineSnapshot = { ...rest, fullAt: previous.fullAt };
  for (const collection of SNAPSHOT_COLLECTIONS) {
    const changed = next[collection] as unknown[];
    if (!changed.length) { (merged as Record<string, unknown>)[collection] = previous[collection]; continue; }
    const incoming = new Map(changed.map((record) => [recordKey(collection, record), record]));
    const kept = (previous[collection] as unknown[]).map((record) => {
      const key = recordKey(collection, record);
      const replacement = incoming.get(key);
      if (replacement) incoming.delete(key);
      return replacement ?? record;
    });
    (merged as Record<string, unknown>)[collection] = kept.concat([...incoming.values()]);
  }
  return merged;
}

/** How long a phone works from change-only downloads before downloading the whole business again. */
export const FULL_DOWNLOAD_EVERY_MS = 24 * 60 * 60_000;
/**
 * Whether the copy was saved before aluminium was weighed per finish: its sections
 * still hold kg, which this app would read as feet. It is downloaded again at once.
 */
export function beforeFinishWeights(snapshot: Pick<OfflineSnapshot, 'products'>) {
  return (snapshot.products as unknown as ProductRecord[]).some((product) => isAluminiumSection(product) && product.unit !== 'FOOT');
}
/**
 * Whether the next download must be whole: the first one, a server without
 * change-only downloads, a day since the last whole one (a safety net), or
 * permissions changed (records once hidden must arrive, ones now hidden go).
 */
export function needsFullDownload(snapshot: OfflineSnapshot, now = Date.now()) {
  return beforeFinishWeights(snapshot) || !snapshot.cursor || !snapshot.fullAt || now - Date.parse(snapshot.fullAt) > FULL_DOWNLOAD_EVERY_MS;
}
export function accessChanged(previous: OfflineSnapshot['access'], next: OfflineSnapshot['access']) {
  const a = [...(previous.permissions ?? [])].sort().join(',');
  const b = [...(next.permissions ?? [])].sort().join(',');
  return a !== b || previous.membersCanViewPurchasePrice !== next.membersCanViewPurchasePrice || previous.role !== next.role;
}

const dropped = <T extends object>(record: T, keys: readonly string[]): T => {
  const copy = { ...record } as Record<string, unknown>;
  for (const key of keys) delete copy[key];
  return copy as T;
};
const costless = <T extends { product?: unknown }>(record: T): T =>
  record.product && typeof record.product === 'object' && 'purchasePrice' in record.product ? { ...record, product: dropped(record.product, ['purchasePrice']) } : record;

/**
 * The shop's copy without anything that tells what goods cost: the same fields
 * the server leaves out for a person who may not see purchase prices, also
 * where a product is carried inside a bill line or a stock record.
 */
export function withoutCosts(view: OfflineSnapshot): OfflineSnapshot {
  const permissions = (view.access.permissions as readonly string[] | undefined)?.filter((permission) => permission !== 'pricing.view');
  return {
    ...view,
    access: { ...view.access, ...(permissions ? { permissions } : {}) } as OfflineSnapshot['access'],
    products: view.products.map((record) => dropped(record, ['purchasePrice'])),
    purchases: view.purchases.map((record) => {
      const visible = dropped(record, ['total', 'subtotal', 'taxTotal', 'amountPaid', 'payments', 'attachment', 'returnedTotal', 'netTotal']) as typeof record & { returns?: ({ items?: object[] } & object)[] };
      return {
        ...visible,
        items: (record.items ?? []).map((item) => costless(dropped(item, ['purchasePrice', 'lineTotal', 'taxAmount']))),
        ...(visible.returns ? { returns: visible.returns.map((note) => ({ ...dropped(note, ['subtotal', 'taxTotal', 'total', 'refundAmount', 'refundMethod']), ...(note.items ? { items: note.items.map((line) => dropped(line, ['lineTotal', 'taxAmount'])) } : {}) })) } : {}),
      } as typeof record;
    }),
    // Records with nothing to hide are passed on as they are, not copied.
    sales: view.sales.map((record) => (record.items?.some((item) => costless(item) !== item) ? { ...record, items: record.items.map(costless) } : record)),
    inventory: view.inventory.map(costless),
    inventoryActivity: view.inventoryActivity.map(costless),
  };
}
