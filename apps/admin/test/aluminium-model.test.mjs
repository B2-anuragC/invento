import { test } from "node:test";
import assert from "node:assert/strict";
import { aluminiumAccount } from "@invento/shared";
import { accountPeriod, accountRows, linePieces, linePiecesError } from "../src/aluminium-model.ts";
import { billEditInput, billEditPreview, editFormFromBill } from "../src/bill-edit.ts";
import { billItems } from "../src/bill-details.ts";
import { returnPreview } from "../src/bill-returns.ts";

const top = { id: "top", name: "3 Track Top Silver", unit: "KG", gstRate: "0", sellingPrice: "280", finishId: "s" };

test("only aluminium sections take pieces, and 0 is a cut piece", () => {
  assert.equal(linePiecesError({}, undefined), "");
  assert.match(linePiecesError(top, ""), /Enter the pieces/);
  assert.equal(linePiecesError(top, "0"), "");
  assert.deepEqual(linePieces(top, "0"), { pieceCount: 0 });
  assert.deepEqual(linePieces({}, "3"), {});
});

test("the account shows a finish's total, then its sections, net of returns", () => {
  const { finishes } = aluminiumAccount({
    from: "2026-12-01", to: "2026-12-31",
    finishes: [{ id: "s", name: "Silver", sellingRate: "280.00", sortOrder: 0, status: "ACTIVE", revision: 1 }],
    products: [{ id: "top", name: "3 Track Top Silver", section: "3 Track Top", finishId: "s", status: "ACTIVE", sellingPrice: "300", purchasePrice: "250", usesFinishRate: false }],
    stock: [{ productId: "top", quantity: "91.7", pieceCount: 23 }],
    movements: [
      { productId: "top", day: "2026-12-05", kind: "bought", kg: "100", pieces: 25, amount: "25000" },
      { productId: "top", day: "2026-12-06", kind: "sold", kg: "12.4", pieces: 3, amount: "3472" },
      { productId: "top", day: "2026-12-07", kind: "returnedIn", kg: "4.1", pieces: 1, amount: "1148" },
    ],
    access: { cost: false, sales: true },
  });
  const [all, section] = accountRows(finishes[0]);
  assert.deepEqual([all.name, all.opening, all.bought, all.sold, all.closing, all.purchaseAmount, all.saleAmount], ["All Silver", "0 kg (0 pcs)", "100 kg (25 pcs)", "8.3 kg (2 pcs)", "91.7 kg (23 pcs)", null, "2324.00"]);
  assert.deepEqual([section.name, section.rate, section.special], ["3 Track Top", "300.00", true]);
});

test("periods are India days, and chosen dates may be back to front", () => {
  const now = new Date("2026-12-30T20:00:00Z"); // Thursday 31 December in India
  assert.deepEqual(accountPeriod("today", {}, now), { from: "2026-12-31", to: "2026-12-31" });
  assert.deepEqual(accountPeriod("week", {}, now), { from: "2026-12-28", to: "2026-12-31" });
  assert.deepEqual(accountPeriod("month", {}, now), { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(accountPeriod("custom", { from: "2026-12-09", to: "2026-12-02" }, now), { from: "2026-12-02", to: "2026-12-09" });
  assert.equal(accountPeriod("custom", { from: "2026-12-09", to: "" }, now), null);
});

test("editing and returning a section's line carries its pieces", () => {
  const bill = { id: "b", status: "COMPLETED", total: "2800", amountPaid: "2800", revision: 1, chargeGst: false, items: [{ id: "l", productId: "top", unit: "KG", quantity: "10", sellingPrice: "280", lineTotal: "2800", pieceCount: 3, product: top }] };
  const form = editFormFromBill("sale", bill);
  const change = (pieces) => ({ ...form, lines: [{ ...form.lines[0], pieces }] });
  assert.equal(form.lines[0].pieces, "3");
  assert.match(billEditPreview("sale", bill, change(""), { top }).error, /Enter the pieces/);
  assert.equal(billEditInput("sale", bill, change("4"), { top }, { requestId: "r", reason: "Recount", refundMethod: "CASH" }).items[0].pieceCount, 4);
  assert.match(returnPreview("sale", bill, { l: "4.1" }).error, /Enter the pieces/);
  assert.match(returnPreview("sale", bill, { l: "4.1" }, { l: "4" }).error, /Only 3 pcs can still be returned/);
  assert.deepEqual(returnPreview("sale", bill, { l: "4.1" }, { l: "1" }).items, [{ itemId: "l", quantity: "4.1", pieceCount: 1 }]);
  assert.equal(billItems("sale", bill)[0].quantity, "10 kg (3 pcs)");
});
