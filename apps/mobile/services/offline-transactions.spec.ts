import { DEFAULT_ROLE_PERMISSIONS } from '@invento/shared';
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AppSession,
  CreateSaleInput,
  CreatePurchaseInput,
  SaleRecord,
  PurchaseRecord,
} from "./api";
import { projectOffline, type LocalRecord, type OfflineSnapshot } from "./offline-model";
import { buildOfflineTransaction } from "./offline-transactions";
const disk = vi.hoisted(() => new Map<string, string>());
const fault = vi.hoisted(() => ({ storage: false }));
const rows = vi.hoisted(() => new Map<string, string>());
vi.mock("./offline-storage", async () => (await import("./test-support/memory-storage")).memoryStorage(disk, fault, rows));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));

const session = { user: { id: "cashier" }, businessId: "shop" } as AppSession;
const sale = (id = "request_sale_1", quantity = "2"): CreateSaleInput => ({
  requestId: id,
  customerId: "customer",
  saleDate: "2026-10-16T10:00:00Z",
  paymentMethod: "CASH",
  amountPaid: "23.60",
  items: [{ productId: "product", quantity, sellingPrice: "10.00" }],
});
const purchase = (id = "request_purchase_1"): CreatePurchaseInput => ({
  requestId: id,
  supplierId: "supplier",
  purchaseDate: "2026-10-16T10:00:00Z",
  amountPaid: "0",
  items: [{ productId: "product", quantity: "4", purchasePrice: "5.00" }],
});

describe("Durable offline transactions", () => {
  let api: typeof import("./offline-catalog");
  let snapshot: OfflineSnapshot;
  let online: boolean, loseResponse: boolean, rejectSale: boolean, aliasesMissing: boolean;
  let rejectStatus = 409, rejectMessage = "Insufficient server stock";
  let downloads: string[] = [], changedSales: SaleRecord[] = [];
  let sent: { path: string; input: Record<string, unknown> }[];
  const transport = async <T>(
    path: string,
    options: RequestInit,
  ): Promise<T> => {
    if (!online) throw new TypeError("Offline");
    if (path.startsWith("/sync/snapshot")) {
      downloads.push(path);
      // A change-only download (since=) carries no records unless a test sets changed ones.
      if (path.includes("since=")) return JSON.parse(JSON.stringify({ ...snapshot, sales: changedSales, purchases: [], products: [], customers: [], suppliers: [], inventory: [], delta: true })) as T;
      return JSON.parse(JSON.stringify(snapshot)) as T;
    }
    const input = JSON.parse(String(options.body));
    sent.push({ path, input });
    if (path === "/sync/push") {
      const record = {
        ...input.payload,
        id: input.entityId,
        revision: 1,
        status: "ACTIVE",
      } as LocalRecord;
      if (input.entity === "customers") snapshot.customers.push(record);
      return { record } as T;
    }
    if (path === "/product-aliases/learn") {
      // An older server has no aliases endpoint.
      if (aliasesMissing) throw Object.assign(new Error("Cannot POST /api/product-aliases/learn"), { status: 404 });
      const saved = (input.aliases as { written: string; productId: string }[]).map((alias, index) => ({ id: `server_alias_${index}`, productId: alias.productId, sellingOptionId: null, alias: alias.written, normalized: alias.written.toLowerCase(), source: "SCAN" as const, timesConfirmed: 1, lastUsedAt: "2026-10-16T12:00:00Z" }));
      snapshot.productAliases = [...(snapshot.productAliases ?? []), ...saved];
      return saved as T;
    }
    if (rejectSale && path === "/sales")
      throw Object.assign(new Error(rejectMessage), {
        status: rejectStatus,
      });
    const kind = path === "/sales" ? "sale" : "purchase";
    const collection = kind === "sale" ? snapshot.sales : snapshot.purchases;
    const duplicate = collection.find(
      (record) => record.requestId === input.requestId,
    );
    if (duplicate) return duplicate as T;
    const built = buildOfflineTransaction(snapshot, kind, input);
    const record = {
      ...built.record,
      id: `server_${input.requestId}`,
      syncState: undefined,
      ...(kind === "sale" ? { invoiceNumber: "INV-001" } : {}),
    };
    if (kind === "sale") snapshot.sales.push(record as SaleRecord);
    else snapshot.purchases.push(record as PurchaseRecord);
    for (const movement of built.movements)
      snapshot.inventory.find(
        (stock) => stock.productId === movement.productId,
      )!.quantity =
        Number(
          snapshot.inventory.find(
            (stock) => stock.productId === movement.productId,
          )!.quantity,
        ) + movement.quantity;
    if (loseResponse) {
      loseResponse = false;
      throw new TypeError("Response lost after commit");
    }
    return record as T;
  };
  beforeEach(async () => {
    vi.resetModules();
    disk.clear();
    rows.clear();
    downloads = []; changedSales = [];
    fault.storage = false;
    online = true;
    loseResponse = false;
    rejectSale = false;
    rejectStatus = 409; rejectMessage = "Insufficient server stock";
    aliasesMissing = false;
    sent = [];
    snapshot = {
      schemaVersion: 1,
      business: { id: "shop", name: "Shop" },
      access: { role: 'OWNER', permissions: [...DEFAULT_ROLE_PERMISSIONS.OWNER], membersCanViewPurchasePrice: true },
      downloadedAt: "2026-10-16T00:00:00Z",
      products: [
        {
          id: "product",
          name: "Product",
          sku: "SKU",
          unit: "PIECE",
          sellingPrice: "10.00",
          purchasePrice: "5.00",
          gstRate: "18",
          status: "ACTIVE",
          revision: 1,
        } as LocalRecord,
      ],
      customers: [
        {
          id: "customer",
          name: "Customer",
          status: "ACTIVE",
          revision: 1,
        } as LocalRecord,
      ],
      suppliers: [
        {
          id: "supplier",
          name: "Supplier",
          status: "ACTIVE",
          revision: 1,
        } as LocalRecord,
      ],
      inventory: [{ productId: "product", quantity: "10" }],
      inventoryActivity: [],
      sales: [],
      purchases: [],
    };
    api = await import("./offline-catalog");
    api.configureOffline(transport, () => session);
    await api.offlineView(session);
    online = false;
  });
  it("uses names learned on a queued sale at once, and teaches the server after the sale syncs", async () => {
    await api.saveOfflineTransaction(session, "sale", sale(), [{ written: "Prodct", productId: "product" }]);
    expect((await api.offlineView(session)).productAliases).toEqual([expect.objectContaining({ normalized: "prodct", productId: "product" })]);
    online = true;
    await api.syncOffline(session);
    expect(sent.find((entry) => entry.path === "/sales")?.input).not.toHaveProperty("learnedAliases");
    expect(sent.at(-1)).toEqual({ path: "/product-aliases/learn", input: { aliases: [{ written: "Prodct", productId: "product" }] } });
    expect((await api.offlineView(session)).productAliases).toEqual([expect.objectContaining({ id: "server_alias_0", normalized: "prodct" })]);
  });

  it("keeps a learned name on the phone when the server has no aliases yet, and never fails the sale", async () => {
    aliasesMissing = true;
    await api.saveOfflineTransaction(session, "sale", sale(), [{ written: "Prodct", productId: "product" }]);
    online = true;
    await api.syncOffline(session);
    const view = await api.offlineView(session);
    expect(view.sales[0]).toMatchObject({ invoiceNumber: "INV-001" });
    expect(view.productAliases).toEqual([expect.objectContaining({ normalized: "prodct", productId: "product" })]);
    expect(await api.offlineCommands(session)).toEqual([]);
  });

  it("persists sale, exact GST and stock atomically, survives restart, then confirms one invoice", async () => {
    const saved = await api.saveOfflineTransaction(session, "sale", sale());
    await api.syncOffline(session);
    expect(saved).toMatchObject({
      syncState: "pending",
      subtotal: "20.00",
      taxTotal: "3.60",
      total: "23.60",
      invoiceNumber: null,
    });
    expect((await api.offlineView(session)).inventory[0].quantity).toBe(8);
    vi.resetModules();
    api = await import("./offline-catalog");
    api.configureOffline(transport, () => session);
    expect((await api.offlineView(session)).sales[0].requestId).toBe(
      sale().requestId,
    );
    online = true;
    await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    const view = await api.offlineView(session);
    expect(view.sales).toHaveLength(1);
    expect(view.sales[0]).toMatchObject({
      id: "server_request_sale_1",
      invoiceNumber: "INV-001",
    });
    expect(view.sales[0].syncState).toBeUndefined();
    expect(view.inventory[0].quantity).toBe(8);
    expect(sent[0].input).toMatchObject({
      requestId: "request_sale_1",
      expectedTotal: "23.60",
    });
  });
  it("deduplicates local retries and prevents overselling stock reserved by earlier device bills", async () => {
    await api.saveOfflineTransaction(session, "sale", sale());
    await api.syncOffline(session);
    await api.saveOfflineTransaction(session, "sale", sale());
    await api.syncOffline(session);
    expect((await api.offlineView(session)).inventory[0].quantity).toBe(8);
    expect(await api.offlineCommands(session)).toHaveLength(1);
    await expect(
      api.saveOfflineTransaction(session, "sale", {
        ...sale("request_sale_2", "9"),
        amountPaid: "0",
      }),
    ).rejects.toThrow(/^Not enough stock of /);
  });
  it("reconciles a lost response from a fresh snapshot without applying stock or posting twice", async () => {
    await api.saveOfflineTransaction(session, "sale", sale());
    await api.syncOffline(session);
    online = true;
    loseResponse = true;
    await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(1);
    await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    expect(sent.filter((request) => request.path === "/sales")).toHaveLength(1);
    expect((await api.offlineView(session)).inventory[0].quantity).toBe(8);
  });
  it("queues purchase stock before a dependent sale and uploads them in order", async () => {
    await api.saveOfflineTransaction(session, "purchase", purchase());
    await api.syncOffline(session);
    await api.saveOfflineTransaction(session, "sale", {
      ...sale("request_sale_2", "12"),
      amountPaid: "0",
    });
    await api.syncOffline(session);
    expect((await api.offlineView(session)).inventory[0].quantity).toBe(2);
    online = true;
    await api.syncOffline(session, true);
    expect(sent.map((request) => request.path)).toEqual([
      "/purchases",
      "/sales",
    ]);
    expect((await api.offlineView(session)).inventory[0].quantity).toBe(2);
  });
  it("uploads an offline-created customer before the bill that references it", async () => {
    const customer = await api.saveOfflineCatalog(session, "customers", {
      name: "New customer",
    });
    await api.syncOffline(session);
    await api.saveOfflineTransaction(session, "sale", {
      ...sale(),
      customerId: customer.id,
    });
    await api.syncOffline(session);
    online = true;
    await api.syncOffline(session, true);
    expect(sent.map((request) => request.path)).toEqual([
      "/sync/push",
      "/sales",
    ]);
    expect(await api.offlineCommands(session)).toHaveLength(0);
  });
  it("retains rejected bills and stock reservations, still sends later bills, and retries the same request", async () => {
    await api.saveOfflineTransaction(session, "sale", sale());
    await api.syncOffline(session);
    await api.saveOfflineTransaction(session, "sale", sale("request_sale_2"));
    await api.syncOffline(session);
    online = true;
    rejectSale = true;
    await api.syncOffline(session, true);
    const commands = await api.offlineCommands(session);
    expect(commands[0]).toMatchObject({
      state: "conflict",
      error: "Insufficient server stock",
    });
    // A refused bill no longer holds back the next bill: it is sent on its own (and refused here too).
    expect(commands[1].state).toBe("conflict");
    expect(sent.filter((request) => request.path === "/sales")).toHaveLength(2);
    expect((await api.offlineView(session)).inventory[0].quantity).toBe(6);
    rejectSale = false;
    await api.retryOfflineConflict(session, commands[0].operationId);
    await api.retryOfflineConflict(session, commands[1].operationId);
    await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    expect(
      sent
        .filter((request) => request.path === "/sales")
        .map((request) => request.input.requestId),
    ).toEqual(["request_sale_1", "request_sale_2", "request_sale_1", "request_sale_2"]);
  });
  it("marks only the refused item when the person's role no longer allows it, and keeps the shop usable", async () => {
    await api.saveOfflineTransaction(session, "sale", sale());
    online = true;
    rejectSale = true; rejectStatus = 403; rejectMessage = "Permission required: sales.create";
    await api.syncOffline(session, true);
    const [command] = await api.offlineCommands(session);
    expect(command.state).toBe("conflict");
    expect(command.error).toMatch(/role no longer allows/);
    // The rest of the app still works: access was not marked as revoked.
    await expect(api.offlineView(session)).resolves.toBeTruthy();
    expect(await api.hasOfflineBusiness(session)).toBe(true);
  });
  it("discards a refused bill so the queue can empty", async () => {
    await api.saveOfflineTransaction(session, "sale", sale());
    online = true;
    rejectSale = true;
    await api.syncOffline(session, true);
    const [command] = await api.offlineCommands(session);
    expect(command.state).toBe("conflict");
    expect((await api.previewOfflineDiscard(session, command.operationId)).map((entry) => entry.operationId)).toEqual([command.operationId]);
    await api.discardOfflineCommand(session, command.operationId);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    // The phone now shows the server's stock again (the provisional sale is gone).
    expect(Number((await api.offlineView(session)).inventory[0].quantity)).toBe(10);
  });
  it("stops changed tax and selling options for review before upload", async () => {
    await api.saveOfflineTransaction(session, "sale", sale());
    await api.syncOffline(session);
    snapshot.products[0] = {
      ...snapshot.products[0],
      gstRate: "12",
    } as LocalRecord;
    online = true;
    await api.syncOffline(session, true);
    expect((await api.offlineCommands(session))[0].state).toBe("conflict");
    expect(sent).toHaveLength(0);
  });
  it("saves a bill without GST offline and syncs it with the same total, even if a GST rate changes", async () => {
    // 2 x 10.00 with GST off: no tax on the line, total 20.00.
    const saved = await api.saveOfflineTransaction(session, "sale", { ...sale("request_no_gst"), amountPaid: "20.00", chargeGst: false });
    expect(saved).toMatchObject({ syncState: "pending", subtotal: "20.00", taxTotal: "0.00", total: "20.00", chargeGst: false });
    expect(saved.items[0]).toMatchObject({ gstRate: "0", taxAmount: "0.00" });
    snapshot.products[0] = { ...snapshot.products[0], gstRate: "12" } as LocalRecord;
    online = true;
    await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    expect(sent[0].input).toMatchObject({ requestId: "request_no_gst", chargeGst: false, expectedTotal: "20.00" });
    expect((await api.offlineView(session)).sales[0]).toMatchObject({ id: "server_request_no_gst", total: "20.00", chargeGst: false });
  });
  it("previews changed tax and only retries the explicitly approved updated bill", async () => {
    await api.saveOfflineTransaction(session, "sale", sale());
    await api.syncOffline(session);
    snapshot.products[0] = {
      ...snapshot.products[0],
      gstRate: "12",
    } as LocalRecord;
    online = true;
    await api.syncOffline(session, true);
    const command = (await api.offlineCommands(session))[0];
    const review = await api.prepareOfflineTransactionReview(
      session,
      command.operationId,
    );
    expect(review.record).toMatchObject({
      total: "22.40",
      amountPaid: "22.40",
    });
    expect(sent).toHaveLength(0);
    await api.applyOfflineTransactionReview(
      session,
      command.operationId,
      review.token,
    );
    await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    expect(snapshot.sales[0]).toMatchObject({
      total: "22.40",
      requestId: "request_sale_1",
    });
  });
  it("does not accept a stale recalculation approval if item settings change again", async () => {
    await api.saveOfflineTransaction(session, "sale", sale());
    await api.syncOffline(session);
    snapshot.products[0] = {
      ...snapshot.products[0],
      gstRate: "12",
    } as LocalRecord;
    online = true;
    await api.syncOffline(session, true);
    const command = (await api.offlineCommands(session))[0];
    const review = await api.prepareOfflineTransactionReview(
      session,
      command.operationId,
    );
    snapshot.products[0] = {
      ...snapshot.products[0],
      gstRate: "5",
    } as LocalRecord;
    await expect(
      api.applyOfflineTransactionReview(
        session,
        command.operationId,
        review.token,
      ),
    ).rejects.toThrow("changed again");
    expect(sent).toHaveLength(0);
    expect((await api.offlineCommands(session))[0].state).toBe("conflict");
  });
  it("does not create a bill or move stock if SQLite rejects the local write", async () => {
    fault.storage = true;
    await expect(
      api.saveOfflineTransaction(session, "sale", sale()),
    ).rejects.toThrow("Storage full");
    expect((await api.offlineView(session)).sales).toHaveLength(0);
    expect((await api.offlineView(session)).inventory[0].quantity).toBe("10");
    expect(await api.offlineCommands(session)).toHaveLength(0);
  });
  it("isolates account storage and enforces roles before recording offline transactions", async () => {
    snapshot.access.role = "MEMBER"; snapshot.access.permissions = [...DEFAULT_ROLE_PERMISSIONS.MEMBER];
    online = true;
    await api.syncOffline(session);
    online = false;
    await expect(
      api.saveOfflineTransaction(session, "purchase", purchase()),
    ).rejects.toThrow("permission");
    expect(
      await api.hasOfflineBusiness({ ...session, businessId: "other" }),
    ).toBe(false);
  });
  const withPack = () => {
    snapshot.products[0] = { ...snapshot.products[0], unit: 'PIECE', sellingOptions: [{ id: 'pack', name: 'Pack of 10', unit: 'PACK', quantity: '1', sellingPrice: '90.00', piecesPerUnit: 10 }] } as LocalRecord;
    snapshot.inventory[0].quantity = '12';
  };
  const packAndLoose = (loose: string, id = 'request_pack_loose'): CreateSaleInput => ({
    ...sale(id), amountPaid: '0',
    items: [{ productId: 'product', sellingOptionId: 'pack', quantity: '1', sellingPrice: '90.00' }, { productId: 'product', unit: 'PIECE', quantity: loose, sellingPrice: '10.00' }],
  });
  it('allows a pack and loose pieces of one product on separate lines within stock', () => {
    withPack();
    const built = buildOfflineTransaction(snapshot, 'sale', packAndLoose('2'));
    expect(built.movements.map((movement) => movement.quantity)).toEqual([-10, -2]);
    expect(built.record.items).toHaveLength(2);
  });
  it('gives a provisional bill the GST details and HSN codes the server will copy', () => {
    const view = { ...snapshot, business: { ...snapshot.business, gstin: '27AAPFU0939F1ZV', stateCode: '27' }, products: snapshot.products.map((product) => ({ ...product, hsnCode: '70052910' })), customers: snapshot.customers.map((customer) => ({ ...customer, gstin: '29AAPFU0939F1ZR' })) } as OfflineSnapshot;
    const record = buildOfflineTransaction(view, 'sale', sale('request_gst_details')).record as SaleRecord;
    expect(record).toMatchObject({ taxType: 'INTER_STATE', sellerGstin: '27AAPFU0939F1ZV', sellerStateCode: '27', buyerGstin: '29AAPFU0939F1ZR', placeOfSupply: '29' });
    expect(record.items[0].hsnCode).toBe('70052910');
    // A shop without a GSTIN (or an older device copy without shop details) issues bills of supply.
    expect(buildOfflineTransaction(snapshot, 'sale', sale('request_unregistered')).record).toMatchObject({ taxType: 'UNREGISTERED', sellerGstin: null, buyerGstin: null });
    expect(buildOfflineTransaction(view, 'purchase', purchase()).record).not.toHaveProperty('taxType');
  });
  it('checks stock across all lines of a product and rejects identical lines', () => {
    withPack();
    expect(() => buildOfflineTransaction(snapshot, 'sale', packAndLoose('3'))).toThrow(/^Not enough stock of /);
    const pack = packAndLoose('1').items[0];
    expect(() => buildOfflineTransaction(snapshot, 'sale', { ...packAndLoose('1'), items: [pack, pack] })).toThrow('Combine the quantity');
    expect(() => buildOfflineTransaction(snapshot, 'purchase', { ...purchase(), items: [purchase().items[0], purchase().items[0]] })).toThrow('only once');
  });
  it('syncs a pack-and-loose bill without a false item-settings conflict', async () => {
    withPack();
    online = true;
    await api.syncOffline(session, true);
    online = false;
    await api.saveOfflineTransaction(session, 'sale', packAndLoose('2'));
    expect((await api.offlineView(session)).inventory[0].quantity).toBe(0);
    online = true;
    await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    expect(sent.find((entry) => entry.path === '/sales')?.input.items).toHaveLength(2);
  });
  it('converts piece and selling-option quantities into the correct stock movement', () => {
    snapshot.products[0] = { ...snapshot.products[0], unit: 'BOX', piecesPerUnit: 24 } as LocalRecord;
    snapshot.inventory[0].quantity = '1';
    const pieces = buildOfflineTransaction(snapshot, 'sale', { ...sale(), amountPaid: '0', items: [{ productId: 'product', unit: 'PIECE', quantity: '3', sellingPrice: '1.00' }] });
    expect(pieces.movements[0].quantity).toBe(-0.125);
    snapshot.products[0] = { ...snapshot.products[0], unit: 'KG', piecesPerUnit: null, sellingOptions: [{ id: 'half-kg', name: 'Half kg', unit: 'KG', quantity: '0.5', sellingPrice: '12.00' }] } as LocalRecord;
    snapshot.inventory[0].quantity = '10';
    const options = buildOfflineTransaction(snapshot, 'sale', { ...sale(), amountPaid: '0', items: [{ productId: 'product', sellingOptionId: 'half-kg', quantity: '2', sellingPrice: '1.00' }] });
    expect(options.movements[0].quantity).toBe(-1);
    expect(options.record).toMatchObject({ total: '28.32' });
  });
  it('downloads only what changed once the server gives a cursor, and everything again a day later', async () => {
    snapshot.cursor = "2026-12-25T10:00:00.000Z";
    online = true;
    // The copy downloaded before had no cursor (an older server): this download is whole and keeps the cursor.
    await api.syncOffline(session, true);
    expect(downloads.at(-1)).toBe("/sync/snapshot");
    changedSales = [{ id: "server_sale", requestId: "elsewhere", total: "5.00", items: [], customer: { id: "customer", name: "Customer" }, saleDate: "2026-12-25" } as unknown as SaleRecord];
    await api.syncOffline(session, true);
    expect(downloads.at(-1)).toBe(`/sync/snapshot?since=${encodeURIComponent(snapshot.cursor)}`);
    const view = await api.offlineView(session);
    expect(view.sales.map((entry) => entry.id)).toContain("server_sale");
    expect(view.products).toHaveLength(snapshot.products.length);
  });
  it('writes only the rows that changed when a bill is saved', async () => {
    await api.saveOfflineTransaction(session, 'sale', sale()); await api.syncOffline(session);
    const before = new Map(rows);
    await api.saveOfflineTransaction(session, 'sale', sale('request_sale_2'));
    const changed = [...rows].filter(([key, value]) => before.get(key) !== value).map(([key]) => key.split('|').slice(1).join('|'));
    expect(changed).toEqual(['v|commands']);
  });
  it('confirms a bill by the accepted request for a role that may create sales but not list them', async () => {
    snapshot.access = { ...snapshot.access, permissions: snapshot.access.permissions!.filter((permission) => permission !== 'sales.view') };
    await api.saveOfflineTransaction(session, 'sale', sale());
    online = true; await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    await api.syncOffline(session, true);
    expect(sent.filter((request) => request.path === '/sales')).toHaveLength(1);
  });
  it('upgrades an existing catalog database without losing queued transactions', async () => {
    await api.saveOfflineTransaction(session, 'sale', sale()); await api.syncOffline(session);
    // An older app kept the whole business as one value (and an older outbox as version 1).
    const scope = `${session.user.id}:${session.businessId}`;
    const legacy = { version: 1, snapshot: JSON.parse(JSON.stringify(snapshot)), commands: await api.offlineCommands(session) };
    rows.clear(); disk.set(scope, JSON.stringify(legacy));
    vi.resetModules(); api = await import('./offline-catalog'); api.configureOffline(transport, () => session);
    expect((await api.offlineView(session)).sales).toHaveLength(1);
    expect(await api.offlineCommands(session)).toHaveLength(1);
    // Converted to one row per record, in one write, and the old value removed with it.
    expect(disk.has(scope)).toBe(false);
    expect(JSON.parse(rows.get(`${scope}|v|state`)!).version).toBe(2);
    expect(rows.has(`${scope}|r|products|product`)).toBe(true);
    // After a restart it reads the rows, and the queued sale still syncs once.
    vi.resetModules(); api = await import('./offline-catalog'); api.configureOffline(transport, () => session);
    online = true; await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    expect(sent.filter((request) => request.path === '/sales')).toHaveLength(1);
  });
  it('does not republish unchanged sync status when a subscribed screen reads the outbox', async () => {
    const listener = vi.fn(); const unsubscribe = api.subscribeSyncStatus(listener);
    await api.offlineCommands(session); await api.offlineView(session); await api.offlineCommands(session);
    expect(listener).not.toHaveBeenCalled(); unsubscribe();
  });
  it('redacts pending purchase costs after a downloaded role change', () => {
    const built = buildOfflineTransaction(snapshot, 'purchase', purchase());
    const view = projectOffline({ version: 2, snapshot: { ...snapshot, access: { role: 'MEMBER', membersCanViewPurchasePrice: false, permissions: DEFAULT_ROLE_PERMISSIONS.MEMBER.filter(p => p !== 'pricing.view') } }, commands: [{ operationId: 'op', entityId: built.record.id, entity: 'purchase', action: 'create', payload: {}, localRecord: built.record, movements: built.movements, state: 'pending', attempts: 0, retryAt: 0 }] });
    expect(view.purchases[0].total).toBeUndefined(); expect(view.purchases[0].amountPaid).toBeUndefined(); expect(view.purchases[0].items[0].purchasePrice).toBeUndefined();
  });
  it('Sync now recovers an old persisted backend-version rejection with the original bill identity', async () => {
    await api.saveOfflineTransaction(session, 'sale', sale()); await api.syncOffline(session);
    for (const [key, value] of rows.entries()) {
      if (!key.endsWith('|v|commands')) continue;
      const saved = JSON.parse(value); saved[0].state = 'conflict'; saved[0].error = 'property expectedTotal should not exist'; rows.set(key, JSON.stringify(saved));
    }
    vi.resetModules(); api = await import('./offline-catalog'); api.configureOffline(transport, () => session);
    expect((await api.offlineCommands(session))[0].error).toContain('Backend update required');
    online = true; await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    expect(sent.filter((request) => request.path === '/sales').map((request) => request.input.requestId)).toEqual(['request_sale_1']);
    expect(sent[0].input.expectedTotal).toBe('23.60');
  });
  it('keeps backend-version failures retryable without dropping total validation or duplicating a bill', async () => {
    await api.saveOfflineTransaction(session, 'sale', sale()); await api.syncOffline(session);
    let legacyServer = true;
    api.configureOffline(async <T>(path: string, options: RequestInit): Promise<T> => {
      if (path === '/sales' && legacyServer) throw Object.assign(new Error('property expectedTotal should not exist'), { status: 422 });
      return transport<T>(path, options);
    }, () => session);
    online = true; await api.syncOffline(session, true);
    expect((await api.offlineCommands(session))[0]).toMatchObject({ state: 'pending', payload: { expectedTotal: '23.60', requestId: 'request_sale_1' } });
    expect(api.getSyncStatus().message).toContain('Backend update required');
    expect(api.getSyncStatus().online).toBe(true);
    legacyServer = false; await api.syncOffline(session, true);
    expect(await api.offlineCommands(session)).toHaveLength(0);
    expect(snapshot.sales).toHaveLength(1); expect(snapshot.inventory[0].quantity).toBe(8);
  });
  it("follows the bill's GST choice exactly as the server does", () => {
    const registered = { ...snapshot, business: { ...snapshot.business, gstin: "27AAPFU0939F1ZV", stateCode: "27" } } as OfflineSnapshot;
    // Off: no GST on any line, also after a discount; the sale keeps its tax type.
    const off = buildOfflineTransaction(registered, "sale", { ...sale("request_gst_off"), amountPaid: "0", discountAmount: "5", chargeGst: false }).record as SaleRecord;
    expect(off).toMatchObject({ subtotal: "20.00", discountTotal: "5.00", taxTotal: "0.00", total: "15.00", chargeGst: false, taxType: "INTRA_STATE" });
    expect(off.items[0]).toMatchObject({ gstRate: "0", taxAmount: "0.00", discountAmount: "5.00" });
    // On, or missing (older queued bills): GST at the product's rate.
    expect(buildOfflineTransaction(registered, "sale", { ...sale("request_gst_on"), chargeGst: true }).record).toMatchObject({ taxTotal: "3.60", total: "23.60", chargeGst: true });
    expect(buildOfflineTransaction(snapshot, "sale", sale("request_gst_missing")).record).toMatchObject({ taxTotal: "3.60", chargeGst: true });
    // Only a shop with a GSTIN may charge GST on a sale; purchases follow the supplier's bill.
    expect(() => buildOfflineTransaction(snapshot, "sale", { ...sale("request_gst_unregistered"), chargeGst: true })).toThrow("Add the shop GSTIN");
    expect(buildOfflineTransaction(snapshot, "sale", { ...sale("request_gst_unregistered_off"), amountPaid: "20.00", chargeGst: false }).record).toMatchObject({ total: "20.00" });
    expect(buildOfflineTransaction(snapshot, "purchase", { ...purchase(), chargeGst: false }).record).toMatchObject({ subtotal: "20.00", taxTotal: "0.00", total: "20.00", chargeGst: false });
    expect(buildOfflineTransaction(snapshot, "purchase", { ...purchase(), chargeGst: true }).record).toMatchObject({ taxTotal: "3.60", total: "23.60" });
    expect(() => buildOfflineTransaction(snapshot, "sale", { ...sale("request_gst_text"), chargeGst: "false" as unknown as boolean })).toThrow("charges GST");
  });

  it("keeps walk-in sales paid in full, as the server requires", () => {
    snapshot.customers.push({ id: "walkin_shop", name: "Walk-in customer", isWalkIn: true, status: "ACTIVE", revision: 1 } as LocalRecord);
    const walkIn = { ...sale("request_walk_in"), customerId: "walkin_shop" };
    // 2 x 10.00 + 18% GST = 23.60
    expect(() => buildOfflineTransaction(snapshot, "sale", { ...walkIn, amountPaid: "0" })).toThrow("paid in full");
    expect(() => buildOfflineTransaction(snapshot, "sale", { ...walkIn, amountPaid: undefined })).toThrow("paid in full");
    expect(buildOfflineTransaction(snapshot, "sale", { ...walkIn, amountPaid: "23.60" }).record).toMatchObject({ total: "23.60", amountPaid: "23.60" });
  });

  it("splits a sale discount before GST exactly as the server does", () => {
    snapshot.products.push({ ...snapshot.products[0], id: "putty", sku: "PUTTY", gstRate: "5" } as LocalRecord);
    snapshot.inventory.push({ productId: "putty", quantity: 10 });
    const items = [{ productId: "product", quantity: "1", sellingPrice: "1000.00" }, { productId: "putty", quantity: "1", sellingPrice: "200.00" }];
    const record = buildOfflineTransaction(snapshot, "sale", { ...sale("request_discount"), amountPaid: "0", items, discountPercent: "10" }).record as SaleRecord;
    // 10% of 1200 is 120: 100 off the 18% line (GST 162) and 20 off the 5% line (GST 9).
    expect(record).toMatchObject({ subtotal: "1200.00", discountTotal: "120.00", discountPercent: "10", taxTotal: "171.00", total: "1251.00" });
    expect(record.items.map((item) => [item.discountAmount, item.taxAmount])).toEqual([["100.00", "162.00"], ["20.00", "9.00"]]);
    expect(() => buildOfflineTransaction(snapshot, "sale", { ...sale("request_discount_2"), amountPaid: "0", items, discountAmount: "1200.01" })).toThrow("up to the bill subtotal");
    expect(buildOfflineTransaction(snapshot, "purchase", purchase()).record).not.toHaveProperty("discountTotal");
  });
  it("uses exact half-up cents for fractional quantities and rejects fractional pieces", () => {
    snapshot.products[0] = {
      ...snapshot.products[0],
      unit: "KG",
      gstRate: "18",
    } as LocalRecord;
    const built = buildOfflineTransaction(snapshot, "sale", {
      ...sale(),
      amountPaid: "0",
      items: [
        { productId: "product", quantity: "0.005", sellingPrice: "1.00" },
      ],
    });
    expect(built.record).toMatchObject({
      subtotal: "0.01",
      taxTotal: "0.00",
      total: "0.01",
    });
    snapshot.products[0] = {
      ...snapshot.products[0],
      unit: "PIECE",
    } as LocalRecord;
    expect(() =>
      buildOfflineTransaction(snapshot, "sale", {
        ...sale(),
        items: [{ productId: "product", quantity: "0.5", sellingPrice: "1" }],
      }),
    ).toThrow("whole");
  });
  it('allows a custom sales role without granting purchasing authority', () => {
    snapshot.access = { role: 'CUSTOM_SALES', membersCanViewPurchasePrice: false, permissions: ['sales.create'] };
    expect(() => buildOfflineTransaction(snapshot, 'sale', sale())).not.toThrow();
    expect(() => buildOfflineTransaction(snapshot, 'purchase', purchase())).toThrow('permission');
  });

});
