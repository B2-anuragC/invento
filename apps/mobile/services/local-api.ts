import { DEFAULT_DOCUMENT_PREFIX, DEFAULT_ROLE_PERMISSIONS, type DocumentSeries, WALK_IN_CUSTOMER_NAME, DOCUMENT_PREFIX_RULE_MESSAGE, financialYearOf, formatDocumentNumber, isAluminiumSection, isManualStockMovement, NOT_A_SECTION_MESSAGE, PIECE_COUNT_MAX, GSTIN_RULE_MESSAGE, gstinStateCode, isValidDocumentPrefix, isValidGstin, normalizeDocumentPrefix, normalizeGstin } from '@invento/shared';
import { randomUUID } from "expo-crypto";
import { readOfflineRows, readOfflineState, writeOfflineRows } from "./offline-storage";
import { buildOfflineTransaction } from "./offline-transactions";
import { planPayment, type PaymentInput } from "./offline-actions";
import { learnLocalAliases } from "./local-aliases";
import type { OfflineSnapshot, LocalRecord } from "./offline-model";
import type { AppSession, ApiUser, BusinessDetails, BusinessDetailsInput, ProductRecord, SaleRecord, PurchaseRecord } from "./api";
import { createLocalFinish, localAluminiumAccount, movePieces, sectionFields, updateLocalFinish } from "./aluminium";
import { applyLocalAdjustment, localProductStock } from "./local-stock";
import { cancelLocalBill, editLocalBill, recordLocalReturn, stockEffectOf, type AllocatedNumber, type LocalBillContext } from "./local-bills";

type LocalDatabase = {
  version: 1;
  profile: ApiUser;
  businesses: { id: string; name: string; slug: string }[];
  snapshots: Record<string, OfflineSnapshot>;
  operations: Record<string, unknown>;
  /** Last invoice number per business, series and financial year, saved with each bill. */
  documentCounters?: Record<string, number>;
  /** Each business's changes in the order they were made, kept for moving a guest shop to an account. */
  journals?: Record<string, GuestJournalEntry[]>;
};

/**
 * A change made on the device, kept as the request the server would have
 * taken. Bills and notes get server ids when uploaded, so the device's ids are
 * kept to map later requests (payments, returns, edits) onto them.
 */
export type GuestJournalEntry = { seq: number; at: string; method: string; path: string; body?: unknown; localId?: string; localItemIds?: string[] };
const unjournaled = new Set(["/auth/logout", "/auth/me", "/sync/snapshot"]);

/** Adds a successful change to its business's journal, in the same storage write as the change. */
function journal(state: LocalDatabase, method: string, path: string, body: unknown, result: unknown, businessId: string) {
  if (method === "GET" || unjournaled.has(path) || !businessId) return;
  const entries = ((state.journals ??= {})[businessId] ??= []);
  const record = result as { id?: unknown; items?: { id?: unknown }[] } | null;
  const billLike = /^\/(sales|purchases)(\/|$)/.test(path) || path === "/businesses";
  entries.push({
    seq: entries.length + 1,
    at: new Date().toISOString(),
    method,
    path,
    ...(body === undefined || (typeof body === "object" && body !== null && !Object.keys(body).length) ? {} : { body }),
    ...(billLike && typeof record?.id === "string" ? { localId: record.id } : {}),
    ...(billLike && Array.isArray(record?.items) ? { localItemIds: record.items.map((item) => String(item.id)) } : {}),
  });
}

/** Deletes everything kept by the device-only handler and returns the ids of the businesses it held. */
export async function deleteLocalDatabase(): Promise<string[]> {
  return queued(async () => {
    const ids = (await load()).businesses.map((business) => business.id);
    await writeOfflineRows([], { clearPrefix: PREFIX, clearLegacy: key });
    memory = null;
    return ids;
  });
}

/** Deletes one business from the device-only handler, with its records, numbers and journal. */
export async function deleteLocalBusiness(businessId: string): Promise<void> {
  return queued(async () => {
    const state = await load();
    state.businesses = state.businesses.filter((business) => business.id !== businessId);
    delete state.snapshots[businessId];
    delete state.journals?.[businessId];
    for (const key of Object.keys(state.operations)) if (key.startsWith(`${businessId}:`)) delete state.operations[key];
    for (const key of Object.keys(state.documentCounters ?? {})) if (key.startsWith(`${businessId}|`)) delete state.documentCounters![key];
    await save(state);
  });
}

/** The changes recorded for a business on this device, oldest first. */
export async function guestJournal(businessId: string): Promise<GuestJournalEntry[]> {
  await writes.catch(() => {});
  return clone((await load()).journals?.[businessId] ?? []);
}
/*
 * The device-only database is kept in pieces (offline-storage.ts, offline_rows)
 * under "invento.standalone.v2|", so a change writes only what it touched:
 *   meta                      profile, businesses, document counters
 *   snap|<businessId>         each business's records
 *   journal|<businessId>|<n>  each recorded change (append-only)
 *   op|<operation>            results of sync commands, for retries
 * It is read once and kept in memory. Anything that fails (a refused request,
 * a full phone) drops the memory copy, so the stored copy stays the truth.
 * Older versions kept it all in one value (invento.standalone.v1).
 */
const key = "invento.standalone.v1";
const PREFIX = "invento.standalone.v2|";
/** Results kept for retried sync commands; the oldest are dropped past this. */
const MAX_OPERATIONS = 2000;
/** Recent stock movements kept per business (the server keeps 100). */
const MAX_ACTIVITY = 200;
let writes: Promise<unknown> = Promise.resolve();
let memory: { state: LocalDatabase; written: Map<string, string>; legacy: boolean } | null = null;
const emptyDatabase = (): LocalDatabase => ({ version: 1, profile: { id: "local-owner", name: "Owner", email: "" }, businesses: [], snapshots: {}, operations: {} });
async function load(): Promise<LocalDatabase> {
  if (memory) return memory.state;
  const rows = await readOfflineRows(PREFIX);
  if (rows.length) {
    const state = emptyDatabase();
    for (const row of rows) {
      const [kind, id] = row.key.slice(PREFIX.length).split("|");
      const value = JSON.parse(row.value);
      if (kind === "meta") Object.assign(state, value);
      else if (kind === "snap") state.snapshots[id] = value;
      else if (kind === "journal") ((state.journals ??= {})[id] ??= []).push(value);
      else if (kind === "op") state.operations[row.key.slice(PREFIX.length + 3)] = value;
    }
    for (const entries of Object.values(state.journals ?? {})) entries.sort((a, b) => a.seq - b.seq);
    memory = { state, written: new Map(rows.map((row) => [row.key, row.value])), legacy: false };
    return state;
  }
  const raw = await readOfflineState(key);
  memory = { state: raw ? JSON.parse(raw) : emptyDatabase(), written: new Map(), legacy: !!raw };
  return memory.state;
}
function toRows(state: LocalDatabase) {
  const { snapshots, journals, operations, ...meta } = state;
  const rows = new Map<string, string>([[`${PREFIX}meta`, JSON.stringify(meta)]]);
  for (const [id, snapshot] of Object.entries(snapshots)) rows.set(`${PREFIX}snap|${id}`, JSON.stringify(snapshot));
  for (const [id, entries] of Object.entries(journals ?? {})) for (const entry of entries) {
    const row = `${PREFIX}journal|${id}|${String(entry.seq).padStart(9, "0")}`;
    // Recorded changes never change: reuse what was written instead of serialising it again.
    rows.set(row, memory?.written.get(row) ?? JSON.stringify(entry));
  }
  for (const [operation, result] of Object.entries(operations)) rows.set(`${PREFIX}op|${operation}`, JSON.stringify(result));
  return rows;
}
/** Saves what changed since the last save, in one write; on failure the memory copy is dropped. */
async function save(state: LocalDatabase) {
  const operations = Object.keys(state.operations);
  for (const old of operations.slice(0, Math.max(0, operations.length - MAX_OPERATIONS))) delete state.operations[old];
  for (const snapshot of Object.values(state.snapshots)) if (snapshot.inventoryActivity.length > MAX_ACTIVITY) {
    // Counts and corrections of aluminium sections are kept: the kg account of an earlier month is worked out from them.
    snapshot.inventoryActivity = snapshot.inventoryActivity.filter((entry, index) => index < MAX_ACTIVITY || (isAluminiumSection(entry.product) && isManualStockMovement(entry.type, entry.note)));
  }
  const next = toRows(state);
  const written = memory?.written ?? new Map<string, string>();
  const changes: { key: string; value: string | null }[] = [];
  for (const [row, value] of next) if (written.get(row) !== value) changes.push({ key: row, value });
  for (const row of written.keys()) if (!next.has(row)) changes.push({ key: row, value: null });
  try {
    if (changes.length || memory?.legacy) await writeOfflineRows(changes, memory?.legacy ? { clearLegacy: key } : {});
  } catch (error) { memory = null; throw error; }
  memory = { state, written: next, legacy: false };
}
/** Forgets the memory copy, so the next request reads the stored one (tests that swap the storage underneath). */
export function forgetLocalMemory() { memory = null; }
/** Runs a change in the write queue; a failure drops the memory copy so nothing half-done is kept. */
function queued<T>(work: () => Promise<T>): Promise<T> {
  const result = writes.catch(() => {}).then(work).catch((error) => { memory = null; throw error; });
  writes = result;
  return result;
}
export async function localSession(): Promise<AppSession> {
  await writes.catch(() => {});
  const state = await load();
  return {
    accessToken: "local-only",
    refreshToken: "local-only",
    businessId: "",
    user: state.profile,
  };
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const invalid = (message: string) => Object.assign(new Error(message), { status: 422 });
/** Shop details on a local-only device, checked with the same rules as the server. */
function updatedLocalBusiness(current: BusinessDetails, input: BusinessDetailsInput): BusinessDetails {
  const text = (value: string | undefined, previous: string | null | undefined) => (value === undefined ? previous : value.trim() || null);
  const next: BusinessDetails = { ...current, email: text(input.email, current.email), phone: text(input.phone, current.phone), address: text(input.address, current.address) };
  if (input.name !== undefined) {
    if (input.name.trim().length < 2) throw invalid("Enter the shop name (at least 2 characters).");
    next.name = input.name.trim();
  }
  if (input.gstin !== undefined) {
    const gstin = normalizeGstin(input.gstin);
    if (gstin && !isValidGstin(gstin)) throw invalid(GSTIN_RULE_MESSAGE);
    next.gstin = gstin || null;
  }
  if (input.stateCode !== undefined) next.stateCode = input.stateCode.trim() || null;
  if (next.gstin) next.stateCode = gstinStateCode(next.gstin);
  for (const key of ["invoicePrefix", "purchasePrefix"] as const) {
    if (input[key] === undefined) continue;
    const prefix = normalizeDocumentPrefix(input[key]!);
    if (!isValidDocumentPrefix(prefix)) throw invalid(DOCUMENT_PREFIX_RULE_MESSAGE);
    next[key] = prefix;
  }
  return next;
}

/**
 * The next number in a series for the date's financial year. The counter is
 * written in the same storage write as the document, and a retried request
 * returns before numbering, so numbers are consecutive like the server's.
 */
function allocateNumber(state: LocalDatabase, snapshot: OfflineSnapshot, series: DocumentSeries, date: string): AllocatedNumber {
  const financialYear = financialYearOf(date);
  const counterKey = `${snapshot.business.id}|${series}|${financialYear}`;
  state.documentCounters ??= {};
  const documentSeq = (state.documentCounters[counterKey] ?? 0) + 1;
  state.documentCounters[counterKey] = documentSeq;
  // Credit and debit notes always use CN and DN.
  const prefixes = snapshot.business as { invoicePrefix?: string; purchasePrefix?: string };
  const prefix = (series === "SALE" ? prefixes.invoicePrefix : series === "PURCHASE" ? prefixes.purchasePrefix : undefined) ?? DEFAULT_DOCUMENT_PREFIX[series];
  return { documentNumber: formatDocumentNumber(prefix, financialYear, documentSeq), financialYear, documentSeq };
}
const billContext = (state: LocalDatabase, snapshot: OfflineSnapshot): LocalBillContext => ({ now: new Date().toISOString(), newId: randomUUID, allocate: (series, date) => allocateNumber(state, snapshot, series, date) });

/** Device-only request handler. No fetch, credentials, cloud account or server is used. */
export function localRequest<T>(
  requested: string,
  options: RequestInit,
  session?: AppSession | null,
): Promise<T> {
  // The device has no change-only downloads: a query (such as since=) is ignored and everything is returned.
  const path = requested.split("?")[0];
  return queued(async () => {
      const state = await load();
      // Device-only data never establishes authority over a server business.
      for (const snapshot of Object.values(state.snapshots)) snapshot.access.permissions = [...DEFAULT_ROLE_PERMISSIONS.OWNER];
      const input =
        typeof options.body === "string" ? JSON.parse(options.body) : {};
      const method = options.method ?? "GET";
      let result: unknown;
      if (path === "/auth/logout") return undefined as T;
      if (path === "/auth/me" && method === "PATCH") {
        state.profile = { ...state.profile, ...input, id: "local-owner" };
        result = state.profile;
      } else if (path === "/businesses" && method === "GET")
        result = state.businesses.map((business) => ({
          role: "OWNER",
          business,
        }));
      else if (path === "/businesses" && method === "POST") {
        if (state.businesses.some((entry) => entry.slug === input.slug))
          throw new Error(
            "A business with this identifier already exists on this device.",
          );
        const business = {
          id: randomUUID(),
          name: input.name,
          slug: input.slug,
        };
        state.businesses.push(business);
        state.snapshots[business.id] = {
          schemaVersion: 1,
          business: { id: business.id, name: business.name },
          access: { role: "OWNER", membersCanViewPurchasePrice: true, permissions: [...DEFAULT_ROLE_PERMISSIONS.OWNER] },
          products: [],
          // Like the server, every shop starts with its walk-in customer for counter sales.
          customers: [{ id: `walkin_${business.id}`, name: WALK_IN_CUSTOMER_NAME, isWalkIn: true, status: "ACTIVE", revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as LocalRecord],
          suppliers: [],
          inventory: [],
          inventoryActivity: [],
          sales: [],
          purchases: [],
          downloadedAt: new Date().toISOString(),
        };
        result = business;
      } else if (/^\/businesses\/[^/]+$/.test(path)) {
        const snapshot = state.snapshots[decodeURIComponent(path.split("/")[2])];
        if (!snapshot) throw Object.assign(new Error("Business not found on this device."), { status: 404 });
        if (method === "PATCH") snapshot.business = updatedLocalBusiness(snapshot.business, input);
        const entry = state.businesses.find((business) => business.id === snapshot.business.id);
        if (entry) entry.name = snapshot.business.name;
        result = clone(snapshot.business);
      } else {
        const snapshot = session?.businessId
          ? state.snapshots[session.businessId]
          : undefined;
        if (!snapshot)
          throw new Error("Create or select a business on this device first.");
        if (path === "/sync/snapshot") {
          snapshot.downloadedAt = new Date().toISOString();
          result = snapshot;
        } else if (path === "/sync/push") {
          const operationKey = `${session!.businessId}:${input.operationId}`;
          if (state.operations[operationKey])
            return clone(state.operations[operationKey]) as T;
          if (input.entity === "opening-stock") {
            if (
              snapshot.inventory.some(
                (entry) => entry.productId === input.payload.productId,
              )
            )
              throw new Error("Opening stock already exists.");
            const product = snapshot.products.find(
              (entry) => entry.id === input.payload.productId,
            );
            if (!product) throw new Error("Product not found on this device.");
            const pieceCount = input.payload.pieceCount as number | undefined;
            if (pieceCount !== undefined && !isAluminiumSection(product as ProductRecord)) throw Object.assign(new Error(NOT_A_SECTION_MESSAGE), { status: 400 });
            if (pieceCount !== undefined && (!Number.isInteger(pieceCount) || pieceCount < 0 || pieceCount > PIECE_COUNT_MAX)) throw invalid("Enter pieces as a whole number.");
            result = {
              record: {
                ...input.payload,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            };
            snapshot.inventory.push((result as { record: any }).record);
            snapshot.inventoryActivity.unshift({
              id: input.operationId,
              productId: product.id,
              product: product as any,
              type: "OPENING_STOCK",
              quantity: input.payload.quantity,
              balanceAfter: input.payload.quantity,
              ...(pieceCount === undefined ? {} : { pieceCount, pieceBalanceAfter: pieceCount }),
              createdAt: new Date().toISOString(),
            });
          } else {
            if (!["products", "customers", "suppliers"].includes(input.entity))
              throw new Error("Unsupported local catalog operation.");
            const records =
              snapshot[input.entity as "products" | "customers" | "suppliers"];
            const previous = records.find(
              (entry) => entry.id === input.entityId,
            );
            if (
              input.action === "update" &&
              (!previous || previous.revision !== input.baseRevision)
            )
              throw Object.assign(
                new Error(
                  "The local record changed. Review it before retrying.",
                ),
                { status: 409 },
              );
            const record = {
              status: "ACTIVE",
              ...previous,
              ...input.payload,
              id: input.entityId,
              revision: (previous?.revision ?? 0) + 1,
              createdAt: previous?.createdAt ?? new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            } as LocalRecord;
            if (input.entity === "products") Object.assign(record, sectionFields(record as LocalRecord & ProductRecord, input.payload, snapshot.aluminiumFinishes ?? [], snapshot.products));
            snapshot[input.entity as "products" | "customers" | "suppliers"] =
              records.filter((entry) => entry.id !== record.id).concat(record);
            result = { record };
          }
          state.operations[operationKey] = result;
        } else if (path === "/aluminium/finishes" && method === "GET") {
          result = snapshot.aluminiumFinishes ?? [];
        } else if (path === "/aluminium/finishes" && method === "POST") {
          // A repeat changes nothing, so it is not stored or journaled again.
          const done = snapshot.aluminiumFinishes?.find((finish) => finish.id === input.id);
          if (done) return clone(done) as T;
          result = createLocalFinish(snapshot, input, randomUUID);
          // Journaled with the device's id, so sections keep their finish when the shop moves to an account.
          input.id = (result as { id: string }).id;
        } else if (/^\/aluminium\/finishes\/[^/]+$/.test(path) && method === "PATCH") {
          result = updateLocalFinish(snapshot, decodeURIComponent(path.split("/")[3]), input, new Date().toISOString());
        } else if (path === "/aluminium/account" && method === "GET") {
          const range = new URLSearchParams(requested.split("?")[1] ?? "");
          result = localAluminiumAccount(snapshot, { from: range.get("from") ?? "", to: range.get("to") ?? "" });
        } else if (path === "/product-aliases" && method === "GET") {
          result = snapshot.productAliases ?? [];
        } else if (path === "/product-aliases/learn" && method === "POST") {
          // Journaled like any change, so moving the guest shop to an account teaches the server too.
          result = learnLocalAliases(snapshot, input.aliases, new Date().toISOString(), randomUUID);
        } else if (
          (path === "/sales" || path === "/purchases") &&
          method === "POST"
        ) {
          const kind = path === "/sales" ? "sale" : "purchase";
          const records = kind === "sale" ? snapshot.sales : snapshot.purchases;
          const existing = records.find(
            (entry) => entry.requestId === input.requestId,
          );
          if (existing) return clone(existing) as T;
          const built = buildOfflineTransaction(snapshot, kind, input);
          if (
            input.expectedTotal !== undefined &&
            Number(built.record.total) !== Number(input.expectedTotal)
          )
            throw Object.assign(
              new Error("Item settings changed the total. Review this bill."),
              { status: 409 },
            );
          // The device numbers its own bills. The counter is written in the same
          // storage write as the bill, and a retried request returned above.
          const record = {
            ...built.record,
            id: randomUUID(),
            syncState: undefined,
            status: "COMPLETED",
            stockEffect: stockEffectOf(snapshot, built.movements),
            ...allocateNumber(state, snapshot, kind === "sale" ? "SALE" : "PURCHASE", kind === "sale" ? input.saleDate : input.purchaseDate),
          };
          if (kind === "sale") snapshot.sales.push(record as SaleRecord);
          else snapshot.purchases.push(record as PurchaseRecord);
          for (const movement of built.movements) {
            let stock = snapshot.inventory.find(
              (entry) => entry.productId === movement.productId,
            );
            if (!stock) {
              stock = { productId: movement.productId, quantity: 0 };
              snapshot.inventory.push(stock);
            }
            stock.quantity = Number(stock.quantity) + movement.quantity;
            const pieces = movePieces(stock, movement.pieces);
            const product = snapshot.products.find(
              (entry) => entry.id === movement.productId,
            )!;
            snapshot.inventoryActivity.unshift({
              id: `${record.id}_${product.id}`,
              productId: product.id,
              product: product as any,
              type: kind === "sale" ? "SALE" : "PURCHASE",
              quantity: Math.abs(movement.quantity),
              balanceAfter: stock.quantity,
              ...(pieces === undefined ? {} : { pieceCount: movement.pieces, pieceBalanceAfter: pieces }),
              createdAt: new Date().toISOString(),
            });
          }
          result = record;
        } else if (/^\/(sales|purchases)\/[^/]+\/payments$/.test(path)) {
          const [, collection, id] = path.split("/");
          const record = (
            collection === "sales" ? snapshot.sales : snapshot.purchases
          ).find((entry) => entry.id === id);
          if (!record) throw new Error("Transaction not found on this device.");
          const duplicate = record.payments?.some(
            (entry) => entry.id === input.requestId,
          );
          if (!duplicate) {
            // The same rules as a payment queued on the phone (and as the server): exact paise,
            // the total after returns, a valid method, and the date the person chose.
            const planned = planPayment(snapshot, collection === "sales" ? "sale" : "purchase", id, input as unknown as PaymentInput);
            Object.assign(record, planned.record);
          }
          result = record;
        } else if (/^\/(sales|purchases)\/[^/]+$/.test(path)) {
          const [, collection, id] = path.split("/");
          result = (
            collection === "sales" ? snapshot.sales : snapshot.purchases
          ).find((entry) => entry.id === id);
          if (!result) throw new Error("Transaction not found on this device.");
        } else if (/^\/(sales|purchases)\/[^/]+\/returns$/.test(path) && method === "POST") {
          const [, collection, id] = path.split("/");
          // A retried return changes nothing, so it is not stored or journaled again.
          const done = (collection === "sales" ? snapshot.sales : snapshot.purchases).find((record) => (record as { returns?: { requestId?: string }[] }).returns?.some((note) => note.requestId === input.requestId));
          if (done?.id === decodeURIComponent(id)) return clone(done) as T;
          result = recordLocalReturn(snapshot, collection === "sales" ? "sale" : "purchase", decodeURIComponent(id), input, billContext(state, snapshot));
        } else if (/^\/(sales|purchases)\/[^/]+\/(items|cancel)$/.test(path) && (method === "PUT" || method === "POST")) {
          const [, collection, id, action] = path.split("/");
          const kind = collection === "sales" ? "sale" : "purchase";
          const bill = (kind === "sale" ? snapshot.sales : snapshot.purchases).find((record) => record.id === decodeURIComponent(id)) as { status?: string; editRequestId?: string } | undefined;
          // A retried edit, or cancelling a cancelled bill, changes nothing, so it is not stored or journaled again.
          if (bill && (action === "items" ? bill.editRequestId === input.requestId : bill.status === "CANCELLED")) return clone(bill) as T;
          result = action === "items" ? editLocalBill(snapshot, kind, decodeURIComponent(id), input, billContext(state, snapshot)) : cancelLocalBill(snapshot, kind, decodeURIComponent(id), input, billContext(state, snapshot));
        } else if (/^\/products\/[^/]+\/stock$/.test(path) && method === "GET") {
          result = localProductStock(snapshot, decodeURIComponent(path.split("/")[2]), new Date().toISOString());
        } else if (path === "/inventory/adjustments" && method === "POST") {
          // The same adjustment sent again (the app stopped between saving it and clearing it from the queue) is applied once.
          const repeat = typeof input.requestId === "string" ? snapshot.inventoryActivity.find((entry) => entry.id === input.requestId) : undefined;
          if (repeat) return clone(repeat) as T;
          const { requestId, ...adjustment } = input as typeof input & { requestId?: string };
          result = applyLocalAdjustment(snapshot, { ...adjustment, id: typeof requestId === "string" ? requestId : randomUUID() }, new Date().toISOString());
        } else if (path.endsWith("/pricing-access")) {
          if (method === "PATCH")
            snapshot.access.membersCanViewPurchasePrice = Boolean(
              input.membersCanViewPurchasePrice,
            );
          result = snapshot.access;
        } else if (path.endsWith("/users") && method === "GET")
          result = [
            {
              id: "local-owner",
              role: "OWNER",
              createdAt: new Date().toISOString(),
              user: state.profile,
            },
          ];
        else
          throw new Error(
            "This feature requires server mode and is unavailable in the local-only build.",
          );
      }
      const businessId = path === "/businesses" ? (result as { id?: string } | null)?.id ?? "" : /^\/businesses\/[^/]+$/.test(path) ? decodeURIComponent(path.split("/")[2]) : session?.businessId ?? "";
      journal(state, method, path, input, result, businessId);
      // Reading changes nothing worth saving.
      if (method !== "GET") await save(state);
      return clone(result) as T;
    });
}
