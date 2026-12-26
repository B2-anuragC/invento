import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSession } from "./api";
import type { OfflineSnapshot } from "./offline-model";
const disk = vi.hoisted(() => new Map<string, string>());
const fault = vi.hoisted(() => ({ write: false }));
const rows = vi.hoisted(() => new Map<string, string>());
vi.mock("./offline-storage", async () => (await import("./test-support/memory-storage")).memoryStorage(disk, fault, rows));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
let api: typeof import("./local-api");
let session: AppSession;
const send = <T>(path: string, body?: unknown) =>
  api.localRequest<T>(
    path,
    body ? { method: "POST", body: JSON.stringify(body) } : { method: "GET" },
    session,
  );
beforeEach(async () => {
  vi.resetModules();
  disk.clear();
  rows.clear();
  fault.write = false;
  api = await import("./local-api");
  session = await api.localSession();
});
async function setup() {
  const business = await send<{ id: string }>("/businesses", {
    name: "My shop",
    slug: "my-shop",
  });
  session.businessId = business.id;
  for (const [entity, entityId, payload] of [
    [
      "products",
      "product",
      {
        name: "Product",
        sku: "SKU",
        status: "ACTIVE",
        unit: "PIECE",
        sellingPrice: "10.00",
        purchasePrice: "5.00",
        minimumStock: "0",
        gstRate: "18",
      },
    ],
    ["customers", "customer", { name: "Customer" }],
    ["suppliers", "supplier", { name: "Supplier" }],
    ["opening-stock", "stock", { productId: "product", quantity: "10" }],
  ] as const)
    await send("/sync/push", {
      operationId: `create-${entityId}`,
      entity,
      entityId,
      action: "create",
      payload,
    });
}
it("starts a fresh local business without a login, server or network and persists it after restart", async () => {
  expect(await send("/businesses")).toEqual([]);
  await setup();
  vi.resetModules();
  api = await import("./local-api");
  expect(
    (await send<OfflineSnapshot>("/sync/snapshot")).inventory[0].quantity,
  ).toBe("10");
  expect(await send("/businesses")).toMatchObject([
    { role: 'OWNER', business: { name: "My shop" } },
  ]);
});
it("records local sales and purchases once, updates stock, numbers them per financial year, and records later payments", async () => {
  await setup();
  const input = {
    requestId: "local_sale_request",
    customerId: "customer",
    saleDate: "2026-10-16T10:00:00Z",
    paymentMethod: "CASH",
    amountPaid: "10",
    expectedTotal: "23.60",
    items: [{ productId: "product", quantity: "2", sellingPrice: "10.00" }],
  };
  const sale = await send<any>("/sales", input);
  await send("/sales", input);
  expect(sale).toMatchObject({ documentNumber: "INV/2026-27/0001", financialYear: "2026-27", documentSeq: 1 });
  expect(sale.invoiceNumber).toBeNull();
  expect(sale.syncState).toBeUndefined();
  const purchase = await send<any>("/purchases", {
    requestId: "local_purchase_request",
    supplierId: "supplier",
    purchaseDate: input.saleDate,
    amountPaid: "0",
    items: [{ productId: "product", quantity: "4", purchasePrice: "5.00" }],
  });
  expect(purchase.documentNumber).toBe("PUR/2026-27/0001");
  const payment = { requestId: "payment_1", amount: "13.60", method: "UPI" };
  await send(`/sales/${sale.id}/payments`, payment);
  await send(`/sales/${sale.id}/payments`, payment);
  const view = await send<OfflineSnapshot>("/sync/snapshot");
  expect(view.sales).toHaveLength(1);
  expect(Number(view.sales[0].amountPaid)).toBe(23.6);
  expect(view.sales[0].payments).toHaveLength(1);
  expect(view.inventory[0].quantity).toBe(12);
});
it("keeps the payment date chosen on the phone and accepts the exact remaining balance", async () => {
  await setup();
  const today = new Date().toISOString();
  const sale = await send<any>("/sales", { requestId: "exact_sale", customerId: "customer", saleDate: today, amountPaid: "0", items: [{ productId: "product", quantity: "1", sellingPrice: "10.30" }] });
  const owed = sale.total;
  const half = (Math.round(Number(owed) * 100) / 2 / 100).toFixed(2);
  const rest = (Math.round(Number(owed) * 100) - Math.round(Number(half) * 100)) / 100;
  await send(`/sales/${sale.id}/payments`, { requestId: "p1", amount: half, method: "CASH", paidAt: today });
  const paid = await send<any>(`/sales/${sale.id}/payments`, { requestId: "p2", amount: rest.toFixed(2), method: "UPI", paidAt: today });
  expect(Number(paid.amountPaid)).toBe(Number(owed));
  expect(paid.payments.at(-1).paidAt).toBe(today);
  await expect(send(`/sales/${sale.id}/payments`, { requestId: "p3", amount: "0.01", method: "CASH" })).rejects.toThrow("remaining balance");
});
it("numbers device bills consecutively, by financial year, and keeps counting after a restart", async () => {
  await setup();
  const sale = (requestId: string, saleDate: string) => send<any>("/sales", {
    requestId, customerId: "customer", saleDate, paymentMethod: "CASH", amountPaid: "0",
    items: [{ productId: "product", quantity: "1", sellingPrice: "10" }],
  });
  expect((await sale("local_request_a", "2026-10-16T10:00:00Z")).documentNumber).toBe("INV/2026-27/0001");
  expect((await sale("local_request_b", "2026-03-31T18:29:00Z")).documentNumber).toBe("INV/2025-26/0001");
  vi.resetModules();
  api = await import("./local-api");
  expect((await sale("local_request_c", "2026-10-17T10:00:00Z")).documentNumber).toBe("INV/2026-27/0002");
  fault.write = true;
  await expect(sale("local_request_d", "2026-10-17T10:00:00Z")).rejects.toThrow("Storage full");
  fault.write = false;
  expect((await sale("local_request_e", "2026-10-17T10:00:00Z")).documentNumber).toBe("INV/2026-27/0003");
});
it("keeps shop details on the device with the server's rules", async () => {
  await setup();
  const path = `/businesses/${session.businessId}`;
  const patch = (body: unknown) => api.localRequest<any>(path, { method: "PATCH", body: JSON.stringify(body) }, session);
  expect(await patch({ gstin: "27aapfu0939f1zv", address: " Shop 12 ", invoicePrefix: "gs" })).toMatchObject({ gstin: "27AAPFU0939F1ZV", stateCode: "27", address: "Shop 12", invoicePrefix: "GS" });
  await expect(patch({ gstin: "27AAPFU0939F1ZW" })).rejects.toThrow("valid 15-character GSTIN");
  await expect(patch({ purchasePrefix: "PURCH" })).rejects.toThrow("prefix");
  expect(await patch({ gstin: "", address: "" })).toMatchObject({ gstin: null, address: null, stateCode: "27" });
  expect(await send<any>(path)).toMatchObject({ name: "My shop", invoicePrefix: "GS" });
  // New device bills use the shop's prefix.
  const sale = await send<any>("/sales", { requestId: "local_prefix_sale", customerId: "customer", saleDate: "2026-10-16T10:00:00Z", paymentMethod: "CASH", amountPaid: "0", items: [{ productId: "product", quantity: "1", sellingPrice: "10" }] });
  expect(sale.documentNumber).toBe("GS/2026-27/0001");
});
it("does not store a local transaction or stock movement when durable storage fails", async () => {
  await setup();
  fault.write = true;
  await expect(
    send("/sales", {
      requestId: "local_sale_request",
      customerId: "customer",
      saleDate: "2026-10-16",
      paymentMethod: "CASH",
      amountPaid: "0",
      items: [{ productId: "product", quantity: "2", sellingPrice: "10" }],
    }),
  ).rejects.toThrow("Storage full");
  fault.write = false;
  const view = await send<OfflineSnapshot>("/sync/snapshot");
  expect(view.sales).toHaveLength(0);
  expect(view.inventory[0].quantity).toBe("10");
});
it("refuses unsupported server features instead of making a network request", async () => {
  await setup();
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  try {
    await expect(send("/unsupported")).rejects.toThrow("local-only");
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
  }
});
it("applies the bill's GST choice to device bills, with the server's rule for shops without a GSTIN", async () => {
  await setup();
  const bill = (requestId: string, extra: Record<string, unknown>) => send<any>("/sales", { requestId, customerId: "customer", saleDate: "2026-10-16T10:00:00Z", paymentMethod: "CASH", amountPaid: "0", items: [{ productId: "product", quantity: "2", sellingPrice: "10.00" }], ...extra });
  expect(await bill("local_no_gst_sale", { chargeGst: false, expectedTotal: "20.00" })).toMatchObject({ documentNumber: "INV/2026-27/0001", chargeGst: false, taxTotal: "0.00", total: "20.00" });
  await expect(bill("local_gst_sale", { chargeGst: true })).rejects.toThrow("Add the shop GSTIN");
  await api.localRequest(`/businesses/${session.businessId}`, { method: "PATCH", body: JSON.stringify({ gstin: "27AAPFU0939F1ZV" }) }, session);
  expect(await bill("local_gst_sale", { chargeGst: true })).toMatchObject({ documentNumber: "INV/2026-27/0002", chargeGst: true, taxTotal: "3.60", total: "23.60" });
  const purchase = await send<any>("/purchases", { requestId: "local_no_gst_purchase", supplierId: "supplier", purchaseDate: "2026-10-16T10:00:00Z", amountPaid: "0", chargeGst: false, items: [{ productId: "product", quantity: "4", purchasePrice: "5.00" }] });
  expect(purchase).toMatchObject({ chargeGst: false, taxTotal: "0.00", total: "20.00" });
});
it("journals each change for moving the shop to an account, in order, with the device's bill ids", async () => {
  await setup();
  const sale = await send<any>("/sales", { requestId: "local_journal_sale", customerId: "customer", saleDate: "2026-10-16T10:00:00Z", paymentMethod: "CASH", amountPaid: "0", items: [{ productId: "product", quantity: "1", sellingPrice: "10" }] });
  // A repeated request, a read and a failed write add nothing.
  await send("/sales", { requestId: "local_journal_sale", customerId: "customer", saleDate: "2026-10-16T10:00:00Z", paymentMethod: "CASH", amountPaid: "0", items: [{ productId: "product", quantity: "1", sellingPrice: "10" }] });
  await send("/sync/snapshot");
  fault.write = true;
  await expect(send(`/sales/${sale.id}/payments`, { requestId: "payment_failed", amount: "1", method: "CASH" })).rejects.toThrow("Storage full");
  fault.write = false;
  await send(`/sales/${sale.id}/payments`, { requestId: "payment_1", amount: "5", method: "UPI" });
  await api.localRequest(`/businesses/${session.businessId}`, { method: "PATCH", body: JSON.stringify({ address: "Shop 12" }) }, session);
  const entries = await api.guestJournal(session.businessId);
  expect(entries.map((entry) => `${entry.seq} ${entry.method} ${entry.path}`)).toEqual([
    "1 POST /businesses",
    "2 POST /sync/push", "3 POST /sync/push", "4 POST /sync/push", "5 POST /sync/push",
    "6 POST /sales",
    `7 POST /sales/${sale.id}/payments`,
    `8 PATCH /businesses/${session.businessId}`,
  ]);
  expect(entries[0]).toMatchObject({ localId: session.businessId, body: { name: "My shop", slug: "my-shop" } });
  expect(entries[1].body).toMatchObject({ entity: "products", entityId: "product" });
  expect(entries[5]).toMatchObject({ localId: sale.id, localItemIds: [sale.items[0].id], body: { requestId: "local_journal_sale" } });
  expect(entries[6].body).toEqual({ requestId: "payment_1", amount: "5", method: "UPI" });
  // Survives a restart, and another business on the device keeps its own journal.
  vi.resetModules();
  api = await import("./local-api");
  expect(await api.guestJournal(session.businessId)).toHaveLength(8);
  expect(await api.guestJournal("another-business")).toEqual([]);
});
it("deletes everything on the device and returns the businesses it held", async () => {
  await setup();
  const id = session.businessId;
  expect(await api.deleteLocalDatabase()).toEqual([id]);
  expect(await send("/businesses")).toEqual([]);
  expect(await api.guestJournal(id)).toEqual([]);
});
it("keeps the device database in pieces, writes nothing for reads, and converts the old single value", async () => {
  await setup();
  const before = new Map(rows);
  await send("/sync/snapshot");
  await send("/products/product/stock");
  expect(new Map(rows)).toEqual(before);
  expect([...rows.keys()].some((key) => key.startsWith("invento.standalone.v2|snap|"))).toBe(true);
  // An older version kept everything as one value: it is read, then converted by the next change.
  const legacy = JSON.parse(JSON.stringify(await api.guestJournal(session.businessId)));
  const view = await send<OfflineSnapshot>("/sync/snapshot");
  const old = { version: 1, profile: { id: "local-owner", name: "Owner", email: "" }, businesses: [{ id: session.businessId, name: "My shop", slug: "my-shop" }], snapshots: { [session.businessId]: view }, operations: {}, journals: { [session.businessId]: legacy } };
  rows.clear(); disk.set("invento.standalone.v1", JSON.stringify(old));
  vi.resetModules(); api = await import("./local-api");
  expect((await send<OfflineSnapshot>("/sync/snapshot")).products.length).toBe(view.products.length);
  await send("/inventory/adjustments", { productId: "product", type: "DAMAGE", quantity: "1" });
  expect(disk.has("invento.standalone.v1")).toBe(false);
  expect(await api.guestJournal(session.businessId)).toHaveLength(legacy.length + 1);
});
it("adjusts stock on the device and journals the adjustment", async () => {
  await setup();
  expect(await send<any>("/products/product/stock")).toMatchObject({ productId: "product", quantity: "10" });
  const movement = await send<any>("/inventory/adjustments", { productId: "product", type: "DAMAGE", quantity: "2", note: "Cracked" });
  expect(movement).toMatchObject({ type: "DAMAGE", quantity: -2, balanceAfter: 8, note: "Cracked" });
  const view = await send<OfflineSnapshot>("/sync/snapshot");
  expect(view.inventory[0].quantity).toBe(8);
  expect(view.inventoryActivity[0]).toMatchObject({ type: "DAMAGE", note: "Cracked" });
  expect((await api.guestJournal(session.businessId)).at(-1)).toMatchObject({ method: "POST", path: "/inventory/adjustments", body: { type: "DAMAGE", quantity: "2" } });
});
it("applies an adjustment sent twice with the same request id only once", async () => {
  await setup();
  const journalled = (await api.guestJournal(session.businessId)).length;
  const body = { productId: "product", type: "DAMAGE", quantity: "2", requestId: "adjust_1" };
  const first = await send<any>("/inventory/adjustments", body);
  const again = await send<any>("/inventory/adjustments", body);
  expect(again).toMatchObject({ id: first.id, balanceAfter: 8 });
  expect((await send<OfflineSnapshot>("/sync/snapshot")).inventory[0].quantity).toBe(8);
  expect(await api.guestJournal(session.businessId)).toHaveLength(journalled + 1);
});
describe("returns on the device", () => {
  const post = <T>(path: string, body: unknown) => send<T>(path, body);
  async function gstSale(extra: Record<string, unknown> = {}) {
    await api.localRequest(`/businesses/${session.businessId}`, { method: "PATCH", body: JSON.stringify({ gstin: "27AAPFU0939F1ZV" }) }, session);
    // 3 × ₹10 less a ₹3 discount, GST 18% on ₹27: ₹31.86.
    return post<any>("/sales", { requestId: "local_return_sale", customerId: "customer", saleDate: "2026-10-16T10:00:00Z", paymentMethod: "UPI", amountPaid: "31.86", chargeGst: true, discountAmount: "3.00", expectedTotal: "31.86", items: [{ productId: "product", quantity: "3", sellingPrice: "10.00" }], ...extra });
  }

  it("records a credit note with the shared amounts, puts stock back and refunds a paid sale", async () => {
    await setup();
    const sale = await gstSale();
    const line = sale.items[0];
    expect(line.stockQuantity).toBe("3.000");
    const bill = await post<any>(`/sales/${sale.id}/returns`, { requestId: "return_1", items: [{ itemId: line.id, quantity: "1" }], reason: " Wrong size " });
    expect(bill.returns).toHaveLength(1);
    expect(bill.returns[0]).toMatchObject({ documentNumber: expect.stringMatching(/^CN\/\d{4}-\d{2}\/0001$/), subtotal: "10.00", discountTotal: "1.00", taxTotal: "1.62", total: "10.62", refundAmount: "10.62", refundMethod: "UPI", reason: "Wrong size" });
    expect(bill.returns[0].items[0]).toMatchObject({ saleItemId: line.id, quantity: "1", stockQuantity: "1.000", lineTotal: "10.00", discountAmount: "1.00", taxAmount: "1.62" });
    expect(bill).toMatchObject({ returnedTotal: "10.62", netTotal: "21.24", amountPaid: "21.24" });
    expect(bill.items[0].returnedQuantity).toBe("1");
    expect(bill.payments.at(-1)).toMatchObject({ kind: "REFUND", amount: "10.62", method: "UPI" });
    const view = await send<OfflineSnapshot>("/sync/snapshot");
    expect(view.inventory[0].quantity).toBe(8);
    expect(view.inventoryActivity[0]).toMatchObject({ type: "RETURN_IN", quantity: 1, balanceAfter: 8, note: bill.returns[0].documentNumber.replace(/^/, "Credit note ") });
    // Returning the rest takes back exactly what is left, and a retry changes nothing.
    const rest = await post<any>(`/sales/${sale.id}/returns`, { requestId: "return_2", items: [{ itemId: line.id, quantity: "2" }] });
    expect(rest.returns[1]).toMatchObject({ documentNumber: expect.stringMatching(/\/0002$/), total: "21.24" });
    expect(rest).toMatchObject({ returnedTotal: "31.86", netTotal: "0.00", amountPaid: "0.00" });
    expect(await post<any>(`/sales/${sale.id}/returns`, { requestId: "return_2", items: [{ itemId: line.id, quantity: "2" }] })).toMatchObject({ returnedTotal: "31.86" });
    await expect(post(`/sales/${sale.id}/returns`, { requestId: "return_3", items: [{ itemId: line.id, quantity: "1" }] })).rejects.toThrow("Product: This item has already been returned in full.");
    expect((await api.guestJournal(session.businessId)).filter((entry) => entry.path.endsWith("/returns"))).toHaveLength(2);
  });

  it("lowers what is owed before refunding, and refuses what the server refuses", async () => {
    await setup();
    const sale = await post<any>("/sales", { requestId: "local_credit_sale", customerId: "customer", saleDate: "2026-10-16T10:00:00Z", paymentMethod: "CASH", amountPaid: "5", items: [{ productId: "product", quantity: "2", sellingPrice: "10.00" }] });
    const line = sale.items[0];
    // ₹23.60 with GST, ₹18.60 owed; returning ₹11.80 only lowers the balance.
    expect(await post<any>(`/sales/${sale.id}/returns`, { requestId: "credit_return", items: [{ itemId: line.id, quantity: "1" }] })).toMatchObject({ returnedTotal: "11.80", amountPaid: "5", returns: [{ refundAmount: "0.00", refundMethod: null }] });
    await expect(post(`/sales/${sale.id}/returns`, { requestId: "credit_return", items: [{ itemId: line.id, quantity: "1" }] }).then(() => post(`/sales/other/returns`, { requestId: "credit_return", items: [] }))).rejects.toThrow("Sale not found.");
    const other = await post<any>("/sales", { requestId: "local_other_sale", customerId: "customer", saleDate: "2026-10-16T10:00:00Z", paymentMethod: "CASH", amountPaid: "0", items: [{ productId: "product", quantity: "1", sellingPrice: "10.00" }] });
    await expect(post(`/sales/${other.id}/returns`, { requestId: "credit_return", items: [{ itemId: other.items[0].id, quantity: "1" }] })).rejects.toThrow("This return request has already been used.");
    await expect(post(`/sales/${sale.id}/returns`, { requestId: "r_x", items: [] })).rejects.toThrow("Choose at least one item to return.");
    await expect(post(`/sales/${sale.id}/returns`, { requestId: "r_y", items: [{ itemId: "missing", quantity: "1" }] })).rejects.toThrow("A returned item is not on this bill.");
    await expect(post(`/sales/${sale.id}/returns`, { requestId: "r_z", items: [{ itemId: line.id, quantity: "0.5" }] })).rejects.toThrow("Product must be returned in whole pieces.");
  });

  it("records a debit note that takes stock out, and changes nothing when the goods are gone", async () => {
    await setup();
    const purchase = await post<any>("/purchases", { requestId: "local_return_purchase", supplierId: "supplier", purchaseDate: "2026-10-16T10:00:00Z", amountPaid: "23.60", paymentMethod: "BANK_TRANSFER", items: [{ productId: "product", quantity: "4", purchasePrice: "5.00" }] });
    const bill = await post<any>(`/purchases/${purchase.id}/returns`, { requestId: "debit_1", items: [{ itemId: purchase.items[0].id, quantity: "2" }] });
    expect(bill.returns[0]).toMatchObject({ documentNumber: expect.stringMatching(/^DN\//), total: "11.80", refundAmount: "11.80", refundMethod: "BANK_TRANSFER" });
    expect(bill.returns[0].items[0]).toMatchObject({ purchaseItemId: purchase.items[0].id, quantity: "2" });
    expect((await send<OfflineSnapshot>("/sync/snapshot")).inventory[0].quantity).toBe(12);
    await post("/sales", { requestId: "local_sell_all", customerId: "customer", saleDate: "2026-10-16T10:00:00Z", paymentMethod: "CASH", amountPaid: "0", items: [{ productId: "product", quantity: "11", sellingPrice: "10.00" }] });
    await expect(post(`/purchases/${purchase.id}/returns`, { requestId: "debit_2", items: [{ itemId: purchase.items[0].id, quantity: "2" }] })).rejects.toThrow("Not enough Product in stock to return: it has already been sold or used.");
    const view = await send<OfflineSnapshot>("/sync/snapshot");
    expect(view.inventory[0].quantity).toBe(1);
    expect((view.purchases[0] as any).returns).toHaveLength(1);
  });
});
describe("editing and cancelling bills on the device", () => {
  const put = <T>(path: string, body: unknown) => api.localRequest<T>(path, { method: "PUT", body: JSON.stringify(body) }, session);
  const stock = async () => Number((await send<OfflineSnapshot>("/sync/snapshot")).inventory[0].quantity);
  const sale = (requestId: string, quantity: string, amountPaid: string, customerId = "customer") => send<any>("/sales", { requestId, customerId, saleDate: "2026-10-16T10:00:00Z", paymentMethod: "UPI", amountPaid, chargeGst: false, items: [{ productId: "product", quantity, sellingPrice: "10.00" }] });
  const edit = (id: string, requestId: string, quantity: string, extra: Record<string, unknown> = {}) => put<any>(`/sales/${id}/items`, { requestId, reason: "Customer took fewer", chargeGst: false, items: [{ productId: "product", quantity, sellingPrice: "10.00" }], ...extra });

  it("edits a sale's items: stock moves by the difference, overpaid money is refunded, the revision goes up", async () => {
    await setup();
    const bill = await sale("local_edit_sale", "2", "20");
    expect(await stock()).toBe(8);
    const more = await edit(bill.id, "edit_1", "3", { revision: 1, expectedTotal: "30.00", expectedRefund: "0.00" });
    expect(more).toMatchObject({ revision: 2, total: "30.00", amountPaid: "20", editReason: "Customer took fewer", documentNumber: bill.documentNumber });
    expect(await stock()).toBe(7);
    const fewer = await edit(bill.id, "edit_2", "1", { revision: 2, expectedRefund: "10.00" });
    expect(fewer).toMatchObject({ revision: 3, total: "10.00", amountPaid: "10.00" });
    expect(fewer.items).toHaveLength(1);
    expect(fewer.payments.at(-1)).toMatchObject({ kind: "REFUND", amount: "10.00", method: "UPI" });
    expect(await stock()).toBe(9);
    // A retry changes nothing and is journaled once.
    expect(await edit(bill.id, "edit_2", "1", { revision: 2 })).toMatchObject({ revision: 3 });
    expect((await api.guestJournal(session.businessId)).filter((entry) => entry.path.endsWith("/items"))).toHaveLength(2);
    const view = await send<OfflineSnapshot>("/sync/snapshot");
    expect(view.inventoryActivity.slice(0, 2).map((entry) => [entry.type, entry.note])).toEqual([["RETURN_IN", `Edited sale ${bill.id}`], ["SALE", `Sale ${bill.id}`]]);
  });

  it("refuses edits the server refuses", async () => {
    await setup();
    const bill = await sale("local_refused_edit", "2", "20");
    await expect(edit(bill.id, "e1", "1", { revision: 5 })).rejects.toThrow("This bill was changed while you were editing it.");
    await expect(edit(bill.id, "e2", "1", { expectedRefund: "0.00" })).rejects.toThrow("A payment was recorded on this bill while you were editing it.");
    await expect(edit(bill.id, "e3", "1", { expectedTotal: "12.00" })).rejects.toThrow("Prices changed while you were editing.");
    await expect(edit(bill.id, "e4", "1", { reason: " " })).rejects.toThrow("Enter why this bill is edited.");
    await expect(edit(bill.id, "e5", "11")).rejects.toThrow("Not enough Product in stock for this change.");
    expect(await stock()).toBe(8);
    // Its product was deactivated since: the bill may keep it.
    await send("/sync/push", { operationId: "deactivate", entity: "products", entityId: "product", action: "update", baseRevision: 1, payload: { status: "INACTIVE" } });
    expect(await edit(bill.id, "e6", "1")).toMatchObject({ total: "10.00" });
    await send(`/sales/${bill.id}/returns`, { requestId: "r1", items: [{ itemId: (await send<any>(`/sales/${bill.id}`)).items[0].id, quantity: "1" }] });
    await expect(edit(bill.id, "e7", "1")).rejects.toThrow("This bill has returns, so its items cannot be edited.");
    await send("/sync/push", { operationId: "walk-in", entity: "customers", entityId: "walk-in-customer", action: "create", payload: { name: "Walk-in customer", isWalkIn: true } });
    await send("/sync/push", { operationId: "reactivate", entity: "products", entityId: "product", action: "update", baseRevision: 2, payload: { status: "ACTIVE" } });
    const walkIn = await sale("local_walk_in", "1", "10.00", "walk-in-customer");
    await expect(edit(walkIn.id, "e8", "2")).rejects.toThrow("A walk-in sale must stay paid in full");
  });

  it("cancels a bill: stock goes back, money paid is refunded and the number stays", async () => {
    await setup();
    const bill = await sale("local_cancel_sale", "2", "20");
    await edit(bill.id, "edit_before_cancel", "3");
    expect(await stock()).toBe(7);
    const cancelled = await send<any>(`/sales/${bill.id}/cancel`, { reason: " Wrong customer " });
    expect(cancelled).toMatchObject({ status: "CANCELLED", cancelReason: "Wrong customer", amountPaid: "0.00", documentNumber: bill.documentNumber });
    expect(cancelled.payments.at(-1)).toMatchObject({ kind: "REFUND", amount: "20.00", method: "UPI" });
    expect(await stock()).toBe(10);
    expect(await send<any>(`/sales/${bill.id}/cancel`, { reason: "Again" })).toMatchObject({ cancelReason: "Wrong customer" });
    expect((await api.guestJournal(session.businessId)).filter((entry) => entry.path.endsWith("/cancel"))).toHaveLength(1);
    await expect(edit(bill.id, "edit_after_cancel", "1")).rejects.toThrow("A cancelled bill cannot be edited.");
    await expect(send(`/sales/${bill.id}/returns`, { requestId: "r_cancelled", items: [{ itemId: cancelled.items[0].id, quantity: "1" }] })).rejects.toThrow("A cancelled bill cannot be returned.");
  });

  it("refuses to cancel a bill with returns, or a purchase whose goods are gone", async () => {
    await setup();
    const bill = await sale("local_returned_sale", "2", "0");
    await send(`/sales/${bill.id}/returns`, { requestId: "r_before_cancel", items: [{ itemId: bill.items[0].id, quantity: "1" }] });
    await expect(send(`/sales/${bill.id}/cancel`, { reason: "No" })).rejects.toThrow("This bill has returns, so it cannot be cancelled.");
    const purchase = await send<any>("/purchases", { requestId: "local_cancel_purchase", supplierId: "supplier", purchaseDate: "2026-10-16T10:00:00Z", amountPaid: "0", chargeGst: false, items: [{ productId: "product", quantity: "5", purchasePrice: "5.00" }] });
    await sale("local_sell_purchase", "14", "0");
    await expect(send(`/purchases/${purchase.id}/cancel`, { reason: "Wrong supplier" })).rejects.toThrow("Stock from this purchase has already been sold or used, so the purchase cannot be cancelled.");
    expect(await stock()).toBe(0);
  });
});
it("deletes one business and keeps the others", async () => {
  await setup();
  const first = session.businessId;
  const second = await send<{ id: string }>("/businesses", { name: "Second shop", slug: "second-shop" });
  await api.deleteLocalBusiness(first);
  expect((await send<any[]>("/businesses")).map((entry) => entry.business.id)).toEqual([second.id]);
  expect(await api.guestJournal(first)).toEqual([]);
  expect(await api.guestJournal(second.id)).toHaveLength(1);
  await api.deleteLocalBusiness(second.id);
  expect(disk.size).toBe(0);
});
