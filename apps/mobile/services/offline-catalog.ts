import { isAluminiumSection, mergeLearnedAliases, NOT_A_SECTION_MESSAGE, type EffectiveAccess, type LearnedAlias, type ProductAliasRecord } from '@invento/shared';
import { sectionFields } from './aluminium';
import { UNIT_LOCKED_MESSAGE } from './product-unit-lock';
import { randomUUID } from 'expo-crypto';
import { readOfflineRows, readOfflineState, writeOfflineRows } from './offline-storage';
import { acknowledgeCommand, accessChanged, commandsToDiscard, mergeSnapshot, needsFullDownload, nextReadyCommand, isTransactionCommand, reconcileTransactions, offlineScope, projectOffline, recordKey, SNAPSHOT_COLLECTIONS, type CatalogEntity, type LocalRecord, type OfflineCommand, type OfflineSnapshot, type OfflineState } from './offline-model';
import { buildOfflineTransaction, productSignature, type TransactionKind, type TransactionRecord } from './offline-transactions';
import type { PlannedAction } from './offline-actions';
import { SERVER_WAKING_MESSAGE, serverAnswers } from './sync-schedule';
import type { AppSession, CreateSaleInput, CreatePurchaseInput, InventoryRecord, ProductRecord, SaleRecord, PurchaseRecord } from './api';

type Transport = <T>(path: string, options: RequestInit, session: AppSession) => Promise<T>;
let transport: Transport;
let migrateUploads: (value: unknown, session: AppSession) => Promise<unknown> = async (value) => value;
let currentSession: () => AppSession | null;
const cache = new Map<string, OfflineState>();
const bootstraps = new Map<string, Promise<OfflineState>>();
const workers = new Map<string, Promise<void>>();
let writes: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();
/** Why the device is offline: no internet on the phone, or the server did not answer. */
export type OfflineReason = 'network' | 'server' | null;
export type SyncStatus = { online: boolean; offlineReason: OfflineReason; syncing: boolean; pending: number; conflicts: number; lastSync: string | null; message: string };
let status: SyncStatus = { online: true, offlineReason: null, syncing: false, pending: 0, conflicts: 0, lastSync: null, message: '' };
export const SERVER_UNREACHABLE_MESSAGE = 'The server cannot be reached. Working from this device. Sync will retry.';
export const getSyncStatus = () => status;
const incompatibleBackend = (message?: string) => !!message && /expectedTotal.*should not exist|Backend update required:/i.test(message);
const backendUpdateMessage = 'Backend update required: this server does not support offline bill total validation. Update/restart the backend, then tap Sync now. Your bill is saved on this device.';
export function subscribeSyncStatus(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
function publish(session?: AppSession, updates: Partial<SyncStatus> = {}) {
  if (session && currentSession && offlineScope(currentSession() ?? session) !== offlineScope(session)) return;
  const state = session ? cache.get(offlineScope(session)) : undefined;
  // Coming back online clears the reason it was offline.
  const reason: Partial<SyncStatus> = updates.online === true ? { offlineReason: null } : {};
  const next = { ...status, ...reason, ...(state ? { pending: state.commands.length, conflicts: state.commands.filter((command) => command.state === 'conflict').length, lastSync: state.snapshot.downloadedAt } : {}), ...updates };
  if ((Object.keys(next) as (keyof SyncStatus)[]).every((key) => Object.is(next[key], status[key]))) return;
  status = next;
  listeners.forEach((listener) => listener());
}
export function configureOffline(transportFn: Transport, sessionFn: () => AppSession | null, migrate?: typeof migrateUploads) { transport = transportFn; currentSession = sessionFn; if (migrate) migrateUploads = migrate; }
let serverCheck: (() => Promise<boolean>) | undefined;
/** A quick check that the server is up, run before each sync so a server that is down is not waited on. */
export function configureServerCheck(check: (() => Promise<boolean>) | undefined) { serverCheck = check; }
function stillActive(session: AppSession) { const active = currentSession?.(); return active && offlineScope(active) === offlineScope(session); }
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const result = writes.catch(() => {}).then(work); writes = result; return result;
}
/*
 * How a business is kept on the phone (offline-storage.ts, table offline_rows),
 * under the prefix "<userId>:<businessId>|":
 *   |r|<collection>|<id>  one row per sale, purchase, product, customer, supplier and stock level
 *   |v|snapshot           the rest of the download: shop details, permissions, aliases, recent stock activity, cursor
 *   |v|commands           the changes waiting to sync, in order
 *   |v|state              outbox version and whether access was revoked
 * A save writes only the rows that changed. Older app versions kept the whole
 * business as one value (business_state); it is converted on first load.
 */
const prefixOf = (scope: string) => `${scope}|`;
const recordRow = (scope: string, collection: string, id: string) => `${scope}|r|${collection}|${id}`;
type StateRow = { version: OfflineState['version']; accessBlocked?: boolean };
function snapshotMeta(snapshot: OfflineSnapshot) {
  const meta: Record<string, unknown> = { ...snapshot };
  for (const collection of SNAPSHOT_COLLECTIONS) delete meta[collection];
  return JSON.stringify(meta);
}
/** The rows that differ between two versions of a business (all rows when there is no previous one). */
function changedRows(scope: string, previous: OfflineState | null, next: OfflineState) {
  const rows: { key: string; value: string | null }[] = [];
  for (const collection of SNAPSHOT_COLLECTIONS) {
    const before = previous?.snapshot[collection] as unknown[] | undefined;
    const after = next.snapshot[collection] as unknown[];
    if (before === after) continue;
    const old = new Map((before ?? []).map((record) => [recordKey(collection, record), record]));
    for (const record of after) {
      const id = recordKey(collection, record);
      if (old.get(id) !== record) rows.push({ key: recordRow(scope, collection, id), value: JSON.stringify(record) });
      old.delete(id);
    }
    for (const id of old.keys()) rows.push({ key: recordRow(scope, collection, id), value: null });
  }
  const meta = snapshotMeta(next.snapshot);
  if (!previous || meta !== snapshotMeta(previous.snapshot)) rows.push({ key: `${scope}|v|snapshot`, value: meta });
  const commands = JSON.stringify(next.commands);
  if (!previous || commands !== JSON.stringify(previous.commands)) rows.push({ key: `${scope}|v|commands`, value: commands });
  const stateRow = JSON.stringify({ version: next.version, accessBlocked: next.accessBlocked } satisfies StateRow);
  if (!previous || previous.version !== next.version || previous.accessBlocked !== next.accessBlocked) rows.push({ key: `${scope}|v|state`, value: stateRow });
  return rows;
}
function fromRows(rows: { key: string; value: string }[], scope: string): OfflineState | null {
  const prefix = prefixOf(scope);
  let meta: Record<string, unknown> | null = null; let commands: OfflineCommand[] = []; let stateRow: StateRow = { version: 2 };
  const collections: Record<string, unknown[]> = Object.fromEntries(SNAPSHOT_COLLECTIONS.map((collection) => [collection, []]));
  for (const row of rows) {
    const [kind, name] = row.key.slice(prefix.length).split('|');
    if (kind === 'r') collections[name]?.push(JSON.parse(row.value));
    else if (name === 'snapshot') meta = JSON.parse(row.value);
    else if (name === 'commands') commands = JSON.parse(row.value);
    else if (name === 'state') stateRow = JSON.parse(row.value);
  }
  if (!meta) return null;
  return { version: stateRow.version, ...(stateRow.accessBlocked ? { accessBlocked: true } : {}), snapshot: { ...meta, ...collections } as unknown as OfflineSnapshot, commands };
}
function checkVersion(state: OfflineState) {
  if (![1, 2].includes(state.version) || state.snapshot.schemaVersion !== 1 || !Array.isArray(state.commands)) throw new Error('Unsupported offline database version. Your saved work has been retained.');
}
const loading = new Map<string, Promise<OfflineState | null>>();
/** Reads a business once per app start (concurrent callers share the read), converting an old single-value copy. */
async function load(session: AppSession): Promise<OfflineState | null> {
  const scope = offlineScope(session);
  if (cache.has(scope)) return cache.get(scope)!;
  if (!loading.has(scope)) loading.set(scope, (async () => {
    const stored = fromRows(await readOfflineRows(prefixOf(scope)), scope);
    if (stored) { checkVersion(stored); if (!cache.has(scope)) cache.set(scope, stored); return cache.get(scope)!; }
    const raw = await readOfflineState(scope);
    if (!raw) return null;
    // An old copy may hold photos as base64 text: move them to files once, while converting.
    let legacy = (raw.includes('base64') ? await migrateUploads(JSON.parse(raw), session) : JSON.parse(raw)) as OfflineState;
    checkVersion(legacy);
    // Older clients must refuse the extended transaction outbox instead of misreading it.
    if (legacy.version === 1) legacy = { ...legacy, version: 2 };
    await serialized(async () => {
      if (cache.has(scope)) return;
      await writeOfflineRows(changedRows(scope, null, legacy), { clearPrefix: prefixOf(scope), clearLegacy: scope });
      cache.set(scope, legacy);
    });
    return cache.get(scope)!;
  })().finally(() => { loading.delete(scope); }));
  return loading.get(scope)!;
}
async function mutate<T>(session: AppSession, update: (state: OfflineState) => T): Promise<T> {
  return serialized(async () => {
    const previous = await load(session);
    if (!previous) throw new Error('Connect once to download this business before working offline.');
    // Record lists are shared, not copied: an update replaces a list or a record, never changes one in
    // place, so changedRows finds what to write by comparing objects. The two lists changed in place
    // (recent stock activity, aliases) and the outbox are copied.
    const state: OfflineState = {
      ...previous,
      snapshot: { ...previous.snapshot, inventoryActivity: [...previous.snapshot.inventoryActivity], ...(previous.snapshot.productAliases ? { productAliases: [...previous.snapshot.productAliases] } : {}) },
      commands: JSON.parse(JSON.stringify(previous.commands)),
    };
    const result = update(state);
    const scope = offlineScope(session);
    const rows = changedRows(scope, previous, state);
    if (rows.length) await writeOfflineRows(rows);
    cache.set(scope, state); publish(session); return result;
  });
}
/**
 * Downloads the business from the server: only what changed since this phone's
 * last download when possible (see needsFullDownload), else all of it.
 * Merge the result into the copy with applyDownload inside the same save, so
 * a change saved while the download ran is not lost.
 */
async function download(session: AppSession, current: OfflineSnapshot | null): Promise<OfflineSnapshot> {
  const since = current && !needsFullDownload(current) ? current.cursor : undefined;
  const fresh = await transport<OfflineSnapshot>(`/sync/snapshot${since ? `?since=${encodeURIComponent(since)}` : ''}`, { method: 'GET' }, session);
  // New permissions can show records a change list would not carry, and hide ones the phone holds.
  if (current && fresh.delta && accessChanged(current.access, fresh.access)) return download(session, { ...current, cursor: undefined });
  return fresh;
}
function applyDownload(state: OfflineState, fresh: OfflineSnapshot) {
  state.snapshot = withKnownAliases(mergeSnapshot(state.snapshot, fresh), state.snapshot);
}
export async function hasOfflineBusiness(session: AppSession) {
  await writes.catch(() => {}); const state = await load(session); return Boolean(state && !state.accessBlocked);
}
async function ensure(session: AppSession): Promise<OfflineState> {
  await writes.catch(() => {});
  const existing = await load(session);
  if (existing) { publish(session); return existing; }
  const scope = offlineScope(session);
  if (!bootstraps.has(scope)) bootstraps.set(scope, (async () => {
    const snapshot = mergeSnapshot({} as OfflineSnapshot, { ...(await download(session, null)), delta: false });
    const state: OfflineState = { version: 2, snapshot, commands: [] };
    await serialized(async () => { await writeOfflineRows(changedRows(scope, null, state), { clearPrefix: prefixOf(scope) }); cache.set(scope, state); });
    publish(session, { online: true, message: '' }); return state;
  })().finally(() => { bootstraps.delete(scope); }));
  return bootstraps.get(scope)!;
}
/** When this device last downloaded the business from the server (null before the first download). */
export async function lastDownloadedAt(session: AppSession): Promise<string | null> {
  return (await load(session).catch(() => null))?.snapshot.downloadedAt ?? null;
}
/**
 * Permissions downloaded with the business, for use while the server cannot be
 * reached. Null when nothing was downloaded or the server has revoked access.
 */
export async function cachedAccess(session: AppSession): Promise<EffectiveAccess | null> {
  const state = await load(session);
  if (!state || state.accessBlocked || state.snapshot.business.id !== session.businessId) return null;
  const { role, permissions } = state.snapshot.access;
  if (!permissions) return null;
  return { userId: session.user.id, businessId: session.businessId, role, permissions: [...permissions], platformAccess: false };
}

/** The view of each saved state, worked out once: screens read it many times between saves. */
const views = new WeakMap<OfflineState, OfflineSnapshot>();
export async function offlineView(session: AppSession) {
  const state = await ensure(session);
  if (state.accessBlocked) throw new Error('Business access was revoked. Reconnect to restore access. Your pending work is retained.');
  let projected = views.get(state);
  if (!projected) { projected = projectOffline(state); views.set(state, projected); }
  // Each caller gets its own lists (it may sort or filter them); the records are shared and read-only.
  const view: OfflineSnapshot = { ...projected };
  for (const key of ['sales', 'purchases', 'products', 'customers', 'suppliers', 'inventory', 'inventoryActivity', 'productAliases'] as const) {
    if (Array.isArray(projected[key])) (view as Record<string, unknown>)[key] = [...(projected[key] as unknown[])];
  }
  const can = (p: string) => (state.snapshot.access.permissions as readonly string[] | undefined)?.includes(p);
  for (const [entity, permission] of Object.entries({ products: 'products.view', customers: 'customers.view', suppliers: 'suppliers.view', sales: 'sales.view', purchases: 'purchases.view', inventory: 'inventory.view', inventoryActivity: 'inventory.view' })) {
    if (!can(permission)) (view as unknown as Record<string, unknown>)[entity] = [];
  }
  if (!can('pricing.view')) {
    view.products = view.products.map(record => { const product = { ...record } as Record<string, unknown>; delete product.purchasePrice; return product as LocalRecord; });
    view.purchases = view.purchases.map(record => {
      const visible = { ...record } as unknown as Record<string, unknown>;
      for (const key of ['total', 'subtotal', 'taxTotal', 'amountPaid', 'attachment', 'payments']) delete visible[key];
      visible.items = record.items.map(item => { const line = { ...item } as Record<string, unknown>; for (const key of ['purchasePrice', 'lineTotal', 'taxAmount']) delete line[key]; return line; });
      return visible as unknown as PurchaseRecord;
    });
  }
  return view;
}
/** Deletes this device's copies of a user's businesses, with anything still waiting in them. */
export async function forgetOfflineBusinesses(userId: string, businessIds: string[]) {
  await serialized(async () => {
    for (const businessId of businessIds) {
      const scope = `${userId}:${businessId}`;
      await writeOfflineRows([], { clearPrefix: prefixOf(scope), clearLegacy: scope });
      cache.delete(scope);
    }
  });
  publish(undefined, { pending: 0, conflicts: 0, message: '' });
}
/** From the phone's network state. Getting the internet back clears only an offline caused by the network: a server that was unreachable stays so until a sync reaches it. */
export function setOfflineConnectivity(online: boolean) {
  if (!online) publish(undefined, { online: false, offlineReason: 'network' });
  else if (status.offlineReason === 'network') publish(undefined, { online: true });
}

/** A server that predates aliases sends none: keep the names this phone already knows. */
function withKnownAliases(next: OfflineSnapshot, previous: OfflineSnapshot): OfflineSnapshot {
  return next.productAliases === undefined && previous.productAliases ? { ...next, productAliases: previous.productAliases } : next;
}

/**
 * Sends names confirmed on a saved bill to the server and keeps them in this
 * phone's copy. Never fails the sync: a server without aliases, or one that is
 * unreachable, still gets the bill; the phone keeps the names it learned.
 */
async function learnAliases(session: AppSession, learned: LearnedAlias[]) {
  let saved: ProductAliasRecord[] | null = null;
  try { saved = await transport<ProductAliasRecord[]>('/product-aliases/learn', { method: 'POST', body: JSON.stringify({ aliases: learned }) }, session); }
  catch { saved = null; }
  await mutate(session, (draft) => {
    const current = draft.snapshot.productAliases ?? [];
    if (saved?.length) {
      const replaced = new Set(saved.map((record) => record.normalized));
      draft.snapshot.productAliases = current.filter((record) => !replaced.has(record.normalized)).concat(saved);
    } else if (!saved) {
      draft.snapshot.productAliases = mergeLearnedAliases(current, learned, new Date().toISOString(), randomUUID);
    }
  }).catch(() => undefined);
}

export async function syncOffline(session: AppSession, force = false): Promise<void> {
  if (!session.businessId || !stillActive(session)) return;
  const scope = offlineScope(session);
  if (workers.has(scope)) return workers.get(scope)!;
  const work = (async () => {
    publish(session, { syncing: true });
    try {
      if (serverCheck && !(await serverAnswers(serverCheck, {
        keepTrying: () => !!stillActive(session) && status.offlineReason !== 'network',
        onWaiting: () => publish(session, { message: SERVER_WAKING_MESSAGE }),
      }))) {
        if (!stillActive(session)) return;
        publish(session, { online: false, offlineReason: 'server', message: SERVER_UNREACHABLE_MESSAGE });
        return;
      }
      await ensure(session);
      if (!stillActive(session)) return;
      // Full replacement avoids timestamp/cursor gaps in this initial milestone.
      const snapshot = await download(session, (await load(session))?.snapshot ?? null);
      await mutate(session, (state) => { applyDownload(state, snapshot); state.accessBlocked = false; reconcileTransactions(state);
        // Older apps classified API-version mismatches as permanent bill conflicts.
        // An explicit Sync now can retry these after the server is updated.
        if (force) for (const entry of state.commands) if (isTransactionCommand(entry) && incompatibleBackend(entry.error)) { entry.state = 'pending'; entry.retryAt = 0; entry.error = undefined; } });
      publish(session, { online: true, message: '' });
      for (;;) {
        if (!stillActive(session)) return;
        const state = await load(session);
        if (!state) return;
        const command = nextReadyCommand(state, force ? Infinity : Date.now());
        if (!command) break;
        const { operationId, entityId, entity, action, baseRevision, payload } = command;
        try {
          if (command.entity === 'action' && command.planned) {
            const { request, bill } = command.planned;
            let path = request.path;
            if (bill) {
              // A bill made on this phone has its server id once it has synced: find it by requestId.
              const list = (bill.kind === 'sale' ? state.snapshot.sales : state.snapshot.purchases) as TransactionRecord[];
              const synced = bill.id.startsWith('local_') ? list.find((entry) => !!bill.requestId && entry.requestId === bill.requestId) : { id: bill.id };
              if (!synced) throw new Error('Waiting for its bill to sync first.');
              path = path.replace('{bill}', encodeURIComponent(synced.id));
            }
            await transport(path, { method: request.method, body: JSON.stringify(request.body) }, session);
            // The server's copy now includes the action: take it and drop the queued one together.
            const confirmed = await download(session, state.snapshot);
            await mutate(session, (draft) => { applyDownload(draft, confirmed); draft.commands = draft.commands.filter((entry) => entry.operationId !== operationId); reconcileTransactions(draft); });
            continue;
          }
          if (isTransactionCommand(command)) {
            const input = command.payload as unknown as CreateSaleInput | CreatePurchaseInput;
            // Expectations are recorded one per item, in item order, so a product on
            // two lines (a pack and loose pieces) is checked with each line's option.
            for (const [index, expected] of (command.expectations ?? []).entries()) {
              const product = state.snapshot.products.find((entry) => entry.id === expected.productId) as ProductRecord | undefined;
              const items = command.entity === 'sale' ? (input as CreateSaleInput).items : [];
              const item = items[index]?.productId === expected.productId ? items[index] : items.find((entry) => entry.productId === expected.productId);
              const optionId = item?.sellingOptionId;
              if (!product || productSignature(product, optionId, input.chargeGst) !== expected.signature) throw Object.assign(new Error('An item’s tax, unit or selling option changed. Review the pending bill before retrying.'), { status: 409 });
            }
            await transport<TransactionRecord>(command.entity === 'sale' ? '/sales' : '/purchases', { method: 'POST', body: JSON.stringify(input) }, session);
            // Refresh stock and replace the provisional record atomically with queue acknowledgement.
            // If this fails, retain the original request ID and safely reconcile on the next connection.
            const confirmed = await download(session, state.snapshot);
            const visible = (confirmed.access.permissions as readonly string[] | undefined)?.includes(command.entity === 'sale' ? 'sales.view' : 'purchases.view');
            // The server accepted the bill. A role that may create bills but not list them never sees
            // it in a download, so for that role the accepted request is the confirmation.
            if (visible && !(command.entity === 'sale' ? confirmed.sales : confirmed.purchases).some((entry) => entry.requestId === input.requestId)) throw new Error('Waiting for transaction confirmation.');
            await mutate(session, (draft) => { applyDownload(draft, confirmed); if (!visible) draft.commands = draft.commands.filter((entry) => entry.operationId !== operationId); reconcileTransactions(draft); });
            if (command.learnedAliases?.length) await learnAliases(session, command.learnedAliases);
            continue;
          }
          const result = await transport<{ record: LocalRecord | InventoryRecord }>('/sync/push', { method: 'POST', body: JSON.stringify({ operationId, entityId, entity, action, baseRevision, payload }) }, session);
          await mutate(session, (draft) => { acknowledgeCommand(draft, operationId, result.record); });
        } catch (error) {
          const code = (error as { status?: number }).status;
          if (code === 401) throw error;
          // A refusal of this one change (a role that can no longer do it) needs the
          // person's attention on this item only. Losing the business entirely is
          // seen by the snapshot download at the start of each sync.
          const forbidden = code === 403;
          const compatibilityError = isTransactionCommand(command) && error instanceof Error && incompatibleBackend(error.message);
          const retryable = !forbidden && (compatibilityError || code === undefined || code === 408 || code === 429 || code >= 500);
          await mutate(session, (draft) => {
            const entry = draft.commands.find((item) => item.operationId === operationId);
            if (!entry) return;
            entry.error = compatibilityError
              ? backendUpdateMessage
              : forbidden ? 'Your role no longer allows this change. Ask the shop owner, or discard it.'
              : error instanceof Error ? error.message : 'Sync failed.';
            entry.attempts += 1;
            entry.retryAt = Date.now() + Math.min(300000, 2000 * 2 ** Math.min(entry.attempts, 7));
            if (!retryable) entry.state = 'conflict';
          });
          if (retryable) { publish(session, { online: compatibilityError, message: compatibilityError ? backendUpdateMessage : 'Changes are saved on this device. Sync will retry.' }); break; }
        }
      }
    } catch (error) {
      const code = (error as { status?: number }).status;
      if (code === 403 && await load(session)) await mutate(session, (state) => { state.accessBlocked = true; }).catch(() => undefined);
      publish(session, { online: false, offlineReason: code === 401 || code === 403 ? null : 'server', message: code === 401 || code === 403 ? 'Sign in or restore business access to synchronize. Local work is retained.' : 'Working from this device. Sync will retry when the API is reachable.' });
    } finally { publish(session, { syncing: false }); }
  })().finally(() => { workers.delete(scope); });
  workers.set(scope, work); return work;
}

export async function saveOfflineCatalog(session: AppSession, entity: CatalogEntity, input: Record<string, unknown>, id?: string): Promise<LocalRecord> {
  await ensure(session);
  const clean = JSON.parse(JSON.stringify(input)) as Record<string, unknown>;
  const result = await mutate(session, (state) => {
    if (state.accessBlocked || !state.snapshot.access.permissions?.includes(`${entity}.${id ? 'update' : 'create'}`)) throw new Error('You do not have permission to change this business.');
    const view = projectOffline(state);
    const previous = id ? view[entity].find((record) => record.id === id) : undefined;
    if (id && !previous) throw new Error('Record not found on this device.');
    const entityId = id ?? randomUUID();
    const now = new Date().toISOString();
    const record = { status: 'ACTIVE', ...previous, ...clean, id: entityId, businessId: session.businessId, revision: previous ? previous.revision + 1 : 1, createdAt: previous?.createdAt ?? now, updatedAt: now } as LocalRecord;
    if (typeof record.name !== 'string' || !record.name.trim() || record.name.length > 160) throw new Error('Enter a name of up to 160 characters.');
    record.name = record.name.trim();
    if (entity !== 'products' && clean.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(clean.email))) throw new Error('Enter a valid email address.');
    if (entity === 'products') {
      const product = record as ProductRecord;
      Object.assign(product, sectionFields(product, clean, view.aluminiumFinishes ?? [], view.products));
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(product.sku)) throw new Error('Enter a valid SKU.');
      product.sku = product.sku.trim().toUpperCase();
      const units = ['PIECE', 'KG', 'GRAM', 'LITRE', 'MILLILITRE', 'METRE', 'SQUARE_FOOT', 'FOOT', 'PACK', 'BOX', 'DOZEN', 'OTHER'];
      if (!units.includes(product.unit)) throw new Error('Select a valid stock unit.');
      for (const amount of [product.purchasePrice, product.sellingPrice]) if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(String(amount))) throw new Error('Enter nonnegative prices with up to two decimal places.');
      if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(product.minimumStock)) throw new Error('Enter a valid minimum stock quantity.');
      product.gstRate ??= '0';
      if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(product.gstRate) || Number(product.gstRate) > 100) throw new Error('Enter a GST rate from 0 to 100.');
      if (product.piecesPerUnit && (!Number.isInteger(product.piecesPerUnit) || product.piecesPerUnit < 1 || product.piecesPerUnit > 100000 || !['BOX', 'PACK', 'DOZEN'].includes(product.unit) || (product.unit === 'DOZEN' && product.piecesPerUnit !== 12))) throw new Error('Enter a valid pieces-per-group size.');
      if (view.products.some((item) => item.id !== entityId && ((item as ProductRecord).sku === product.sku || (product.barcode && (item as ProductRecord).barcode === product.barcode)))) throw new Error('A product with this SKU or barcode already exists on this device.');
      product.piecesPerUnit = product.unit === 'DOZEN' ? 12 : product.piecesPerUnit ?? null;
      if (previous && view.inventory.some((stock) => stock.productId === entityId) && (product.unit !== (previous as ProductRecord).unit || product.piecesPerUnit !== ((previous as ProductRecord).piecesPerUnit ?? null))) throw new Error(UNIT_LOCKED_MESSAGE);
    }
    state.commands.push({ operationId: randomUUID(), entityId, entity, action: previous ? 'update' : 'create', ...(previous ? { baseRevision: previous.revision } : {}), payload: clean, localRecord: record, state: 'pending', attempts: 0, retryAt: 0 });
    return record;
  });
  // Sent with the next scheduled sync (every 30 minutes) or Sync now.
  return result;
}

export async function saveOfflineOpening(session: AppSession, productId: string, quantity: string, pieceCount?: number): Promise<InventoryRecord> {
  await ensure(session);
  const record = await mutate(session, (state) => {
    if (state.accessBlocked || !state.snapshot.access.permissions?.includes('inventory.adjust')) throw new Error('You do not have permission to record stock.');
    const view = projectOffline(state);
    const product = view.products.find((item) => item.id === productId) as ProductRecord | undefined;
    if (!product || product.status !== 'ACTIVE') throw new Error('Select an active product.');
    if (view.inventory.some((item) => item.productId === productId)) throw new Error('Opening stock is already recorded on this device.');
    if (!/^\d{1,9}(?:\.\d{1,3})?$/.test(quantity)) throw new Error('Enter a nonnegative quantity with up to three decimal places.');
    const scaled = Math.round(Number(quantity) * 1000);
    if (product.piecesPerUnit && (scaled * product.piecesPerUnit) % 1000 !== 0) throw new Error('Grouped stock must represent whole pieces.');
    if (pieceCount !== undefined && !isAluminiumSection(product)) throw new Error(NOT_A_SECTION_MESSAGE);
    const counted = pieceCount === undefined ? {} : { pieceCount };
    const now = new Date().toISOString();
    const stock = { productId, quantity, ...counted, createdAt: now, updatedAt: now, product };
    state.commands.push({ operationId: randomUUID(), entityId: randomUUID(), entity: 'opening-stock', action: 'create', payload: { productId, quantity, ...counted }, localRecord: stock, state: 'pending', attempts: 0, retryAt: 0 });
    return stock;
  });
  return record;
}

export async function retryOfflineConflict(session: AppSession, operationId: string) {
  await mutate(session, (state) => {
    const entry = state.commands.find((command) => command.operationId === operationId);
    if (!entry) return;
    // Retries retain their exact identity and payload; revision conflicts need editing tools in a later milestone.
    entry.state = 'pending'; entry.retryAt = 0; entry.error = undefined;
  });
  void syncOffline(session, true);
}
/** What discarding a queued item would remove: the item and the later ones that depend on it. */
export async function previewOfflineDiscard(session: AppSession, operationId: string): Promise<OfflineCommand[]> {
  const state = await load(session);
  return state ? commandsToDiscard(state, operationId) : [];
}
/**
 * Removes a queued item the server refused, with the later items that depend
 * on it, so the rest of the queue can sync. The phone's copy then shows the
 * server's version of those records.
 */
export async function discardOfflineCommand(session: AppSession, operationId: string) {
  const removed = await mutate(session, (state) => {
    const ids = new Set(commandsToDiscard(state, operationId).map((command) => command.operationId));
    state.commands = state.commands.filter((command) => !ids.has(command.operationId));
    return ids.size;
  });
  if (removed) void syncOffline(session, true);
  return removed;
}
/**
 * For a product, customer or supplier edit refused because another device
 * changed the record first: sends this phone's version on top of the latest
 * one (the other device's change to the same fields is replaced).
 */
export async function keepOfflineChange(session: AppSession, operationId: string) {
  await mutate(session, (state) => {
    const command = state.commands.find((entry) => entry.operationId === operationId);
    if (!command || command.state !== 'conflict' || command.action !== 'update' || !['products', 'customers', 'suppliers'].includes(command.entity) || command.baseRevision === undefined) throw new Error('Only an edit to a product or contact can be kept this way.');
    const current = state.snapshot[command.entity as CatalogEntity].find((record) => record.id === command.entityId);
    if (!current) throw new Error('This record was deleted on another device. Discard the change instead.');
    // Later queued edits of the same record were numbered from this one: move them all.
    const offset = current.revision - command.baseRevision;
    const index = state.commands.indexOf(command);
    for (const entry of state.commands.slice(index)) {
      if (entry.entityId !== command.entityId || entry.baseRevision === undefined) continue;
      entry.baseRevision += offset;
      (entry.localRecord as LocalRecord).revision += offset;
    }
    command.state = 'pending'; command.retryAt = 0; command.error = undefined; command.attempts = 0;
  });
  void syncOffline(session, true);
}
export async function offlineCommands(session: AppSession): Promise<OfflineCommand[]> { return (await ensure(session)).commands.map((entry) => incompatibleBackend(entry.error) ? { ...entry, error: backendUpdateMessage } : entry); }

export async function saveOfflineTransaction(session: AppSession, kind: TransactionKind, input: CreateSaleInput | CreatePurchaseInput, learnedAliases: LearnedAlias[] = []): Promise<TransactionRecord> {
  await ensure(session);
  const payload = JSON.parse(JSON.stringify({ ...input, requestId: input.requestId ?? randomUUID() })) as CreateSaleInput | CreatePurchaseInput;
  const record = await mutate(session, (state) => {
    if (state.accessBlocked || !state.snapshot.access.permissions?.includes(kind === 'sale' ? 'sales.create' : 'purchases.create')) throw new Error('Transaction creation permission is unavailable.');
    const view = projectOffline(state);
    const duplicate = (kind === 'sale' ? view.sales : view.purchases).find((entry) => entry.requestId === payload.requestId);
    if (duplicate) return duplicate;
    const { record, movements, expectations } = buildOfflineTransaction(view, kind, payload);
    state.commands.push({ operationId: randomUUID(), entityId: record.id, entity: kind, action: 'create', payload: { ...payload, expectedTotal: String(record.total) } as unknown as Record<string, unknown>, localRecord: record, movements, expectations, ...(learnedAliases.length ? { learnedAliases } : {}), state: 'pending', attempts: 0, retryAt: 0 });
    return record;
  });
  return record;
}
/**
 * Does an action on the phone's copy and queues it for the next sync: `plan`
 * checks it against the business as the phone shows it and works out its
 * effect. Saving the same request again (same requestId) queues it only once.
 */
export async function saveOfflineAction(session: AppSession, permission: string, plan: (view: OfflineSnapshot) => PlannedAction): Promise<PlannedAction> {
  await ensure(session);
  return mutate(session, (state) => {
    if (state.accessBlocked || !(state.snapshot.access.permissions as readonly string[] | undefined)?.includes(permission)) throw new Error('You do not have permission to do this.');
    const action = plan(projectOffline(state));
    const requestId = action.request.body.requestId;
    if (requestId && state.commands.some((entry) => entry.planned?.request.path === action.request.path && entry.planned.request.body.requestId === requestId)) return action;
    const queuedAt = new Date().toISOString();
    state.commands.push({ operationId: randomUUID(), entityId: action.bill?.id ?? action.movements?.[0]?.productId ?? state.snapshot.business.id, entity: 'action', action: 'update', payload: {}, localRecord: (action.record ?? {}) as TransactionRecord, planned: action, queuedAt, state: 'pending', attempts: 0, retryAt: 0 });
    return action;
  });
}
export async function refreshOfflineSnapshot(session: AppSession) {
  await syncOffline(session, true);
}
export async function rememberConfirmedTransaction(session: AppSession, kind: 'sale' | 'purchase', record: SaleRecord | PurchaseRecord) {
  await mutate(session, (state) => {
    if (kind === 'sale') state.snapshot.sales = state.snapshot.sales.filter((entry) => entry.id !== record.id).concat(record as SaleRecord);
    else state.snapshot.purchases = state.snapshot.purchases.filter((entry) => entry.id !== record.id).concat(record as PurchaseRecord);
  });
}

/** Preview a rejected bill using current downloaded item settings. Never resubmit silently. */
export async function prepareOfflineTransactionReview(session: AppSession, operationId: string) {
  await syncOffline(session, true);
  if (!status.online || !stillActive(session)) throw new Error('Connect to review the latest item settings before retrying this bill.');
  const state = await load(session);
  const command = state?.commands.find((entry) => entry.operationId === operationId);
  if (!state || !command || !isTransactionCommand(command) || command.state !== 'conflict') throw new Error('This bill is already synchronized or no longer needs review.');
  const view = projectOffline({ ...state, commands: state.commands.slice(0, state.commands.findIndex((entry) => entry.operationId === operationId)) });
  const original = command.localRecord as TransactionRecord;
  const input = JSON.parse(JSON.stringify(command.payload)) as CreateSaleInput | CreatePurchaseInput;
  const fullyPaid = input.amountPaid !== undefined && Number(input.amountPaid) === Number(original.total);
  const preview = buildOfflineTransaction(view, command.entity as TransactionKind, fullyPaid ? { ...input, amountPaid: '0' } : input);
  const payload = { ...input, expectedTotal: String(preview.record.total), ...(fullyPaid ? { amountPaid: String(preview.record.total) } : {}) };
  const rebuilt = buildOfflineTransaction(view, command.entity as TransactionKind, payload);
  return { ...rebuilt, payload, originalTotal: original.total, token: JSON.stringify([payload, rebuilt.expectations, rebuilt.movements]) };
}
export async function applyOfflineTransactionReview(session: AppSession, operationId: string, approvedToken: string) {
  const review = await prepareOfflineTransactionReview(session, operationId);
  if (review.token !== approvedToken) throw new Error('Item settings changed again. Review the updated bill before retrying.');
  await mutate(session, (state) => {
    const command = state.commands.find((entry) => entry.operationId === operationId);
    if (!command || command.state !== 'conflict') throw new Error('This bill no longer needs review.');
    command.payload = review.payload as unknown as Record<string, unknown>;
    command.localRecord = review.record; command.movements = review.movements; command.expectations = review.expectations;
    command.state = 'pending'; command.error = undefined; command.retryAt = 0; command.attempts = 0;
  });
  void syncOffline(session, true);
}

/** Refresh authorization/data without replaying pending writes as a side effect. */
export async function refreshOfflineAccess(session: AppSession) {
  await ensure(session);
  const snapshot = await download(session, (await load(session))?.snapshot ?? null);
  await mutate(session, state => { applyDownload(state, snapshot); state.accessBlocked = false; reconcileTransactions(state); });
}
