import { test } from "node:test";
import assert from "node:assert/strict";
import { aluminiumAccount } from "@invento/shared";
import { accountPeriod, accountRows, billableProducts, isOldAluminiumBill, lineSections, sectionDraft, sectionQuantity, sectionsError, sectionShortage, sectionsOfFinish } from "../src/aluminium-model.ts";
import { addEditLine, billEditInput, billEditPreview, editFormFromBill, productMatches } from "../src/bill-edit.ts";
import { billItems } from "../src/bill-details.ts";
import { returnableLines, returnPreview } from "../src/bill-returns.ts";
import { purchaseChoices } from "../src/workspace-model.ts";

const silver = { id: "kg-s", name: "Aluminium Silver", unit: "KG", gstRate: "0", sellingPrice: "285", purchasePrice: "240", finishId: "s", section: null };
const top = { id: "top", name: "3 Track Top Silver", section: "3 Track Top", unit: "FOOT", sellingPrice: "0", finishId: "s", pieceLengthFeet: "16" };
const rail = { id: "rail", name: "Interlock Silver", section: "Interlock", unit: "FOOT", sellingPrice: "0", finishId: "s", pieceLengthFeet: "12" };
const glass = { id: "glass", name: "Glass", unit: "SQUARE_FOOT", sellingPrice: "55" };
const catalog = [silver, top, rail, glass];
const draft = (patch = {}) => ({ ...sectionDraft(top, false), ...patch });

test("a bill line is a finish or an ordinary product, and sections are chosen under the finish", () => {
  assert.deepEqual(billableProducts(catalog).map((p) => p.id), ["kg-s", "glass"]);
  assert.deepEqual(sectionsOfFinish([...catalog, { ...rail, id: "off", status: "INACTIVE" }, { ...rail, id: "other", finishId: "c" }], silver).map((p) => p.id), ["top", "rail"]);
  assert.deepEqual(sectionsOfFinish(catalog, glass), []);
  assert.deepEqual(productMatches("sale", catalog, "silver").map((p) => p.id), ["kg-s"]);
  // A supplier given only a section offers its finish.
  assert.deepEqual(purchaseChoices(catalog, { categories: [], productIds: ["top"] }).map((p) => p.id), ["kg-s"]);
});

test("a finish needs a section; pieces, feet and length are checked and sent only when typed", () => {
  assert.equal(sectionsError(glass, undefined), "");
  assert.match(sectionsError(silver, []), /at least one section/);
  assert.match(sectionsError(silver, [draft({ pieces: "1.5" })]), /^3 Track Top: Enter pieces/);
  assert.match(sectionsError(silver, [draft({ lengthFeet: "0" })]), /full length/);
  assert.equal(sectionsError(silver, [draft()]), "");
  assert.deepEqual(lineSections(silver, [draft({ pieces: "8", feet: "5" }), sectionDraft(rail, true)]), { sections: [{ productId: "top", pieces: 8, feet: "5" }, { productId: "rail", lengthFeet: "12" }] });
  assert.deepEqual(lineSections(glass, undefined), {});
});

test("warns when a section runs short, counting what the saved bill already took", () => {
  assert.equal(sectionShortage(draft({ pieces: "2", feet: "5" }), top, 37), "");
  assert.match(sectionShortage(draft({ pieces: "2", feet: "6" }), top, 37), /Only 2 pcs \+ 5 ft in stock/);
  assert.equal(sectionShortage(draft({ pieces: "3" }), top, 0, 48), "");
  assert.match(sectionShortage(draft({ pieces: "4" }), top, 0, 48), /Only 0 pcs/);
  // A purchase takes stock out only when it is edited down.
  assert.equal(sectionShortage(draft({ pieces: "5" }), top, 0, -48, -1), "");
  assert.match(sectionShortage(draft({ pieces: "1" }), top, 16, -48, -1), /Only 1 pc/);
  assert.equal(sectionShortage(draft({ pieces: "9" }), top, undefined), "");
  assert.deepEqual([sectionQuantity("123", "16"), sectionQuantity("-37", "16"), sectionQuantity("-16", "16"), sectionQuantity("0", null)], ["7 pcs + 11 ft", "−(2 pcs + 5 ft)", "−1 pc", "0 pcs"]);
});

test("the account shows a finish in kg with its money, then its sections in pieces and feet", () => {
  const { finishes } = aluminiumAccount({
    from: "2026-12-01", to: "2026-12-31",
    finishes: [{ id: "s", name: "Silver", sellingRate: "285.00", sortOrder: 0, status: "ACTIVE", revision: 1 }],
    products: [silver, top].map((product) => ({ ...product, status: "ACTIVE" })),
    stock: [{ productId: "kg-s", quantity: "91.7" }, { productId: "top", quantity: "123" }],
    movements: [
      { productId: "kg-s", day: "2026-12-05", kind: "bought", quantity: "100", amount: "25000" },
      { productId: "kg-s", day: "2026-12-06", kind: "sold", quantity: "12.4", amount: "3472" },
      { productId: "kg-s", day: "2026-12-07", kind: "returnedIn", quantity: "4.1", amount: "1148" },
      { productId: "top", day: "2026-12-06", kind: "sold", quantity: "37" },
    ],
    access: { cost: false, sales: true },
  });
  const [all, section] = accountRows(finishes[0]);
  assert.deepEqual([all.name, all.opening, all.bought, all.sold, all.closing, all.purchaseAmount, all.saleAmount], ["All Silver", "0 kg", "100 kg", "8.3 kg", "91.7 kg", null, "2324.00"]);
  assert.deepEqual([section.name, section.opening, section.sold, section.closing, section.saleAmount], ["3 Track Top · 16 ft", "10 pcs", "2 pcs + 5 ft", "7 pcs + 11 ft", null]);
});

test("periods are India days, and chosen dates may be back to front", () => {
  const now = new Date("2026-12-30T20:00:00Z"); // Thursday 31 December in India
  assert.deepEqual(accountPeriod("today", {}, now), { from: "2026-12-31", to: "2026-12-31" });
  assert.deepEqual(accountPeriod("week", {}, now), { from: "2026-12-28", to: "2026-12-31" });
  assert.deepEqual(accountPeriod("month", {}, now), { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(accountPeriod("custom", { from: "2026-12-09", to: "2026-12-02" }, now), { from: "2026-12-02", to: "2026-12-09" });
  assert.equal(accountPeriod("custom", { from: "2026-12-09", to: "" }, now), null);
});

const bill = {
  id: "b", status: "COMPLETED", total: "2850", amountPaid: "2850", revision: 1, chargeGst: false,
  items: [{ id: "l", productId: "kg-s", unit: "KG", quantity: "10", sellingPrice: "285", lineTotal: "2850", product: silver, sections: [
    { productId: "top", name: "3 Track Top", pieces: 2, feet: "5.00", lengthFeet: "16.00", stockFeet: "37.000", returnedFeet: "0" },
    { productId: "rail", name: "Interlock", pieces: 0, feet: "0", lengthFeet: "12.00", stockFeet: "0", returnedFeet: "0" },
  ] }],
};
const byId = Object.fromEntries(catalog.map((product) => [product.id, product]));

test("editing a finish's line carries its sections with the length they were billed at", () => {
  const form = editFormFromBill("sale", bill);
  const change = (sections) => ({ ...form, lines: [{ ...form.lines[0], sections }] });
  const rows = form.lines[0].sections;
  assert.deepEqual(rows[0], { productId: "top", name: "3 Track Top", pieces: "2", feet: "5", lengthFeet: "16" });
  assert.match(billEditPreview("sale", bill, form, byId).error, /^Change an item/);
  assert.match(billEditPreview("sale", bill, change([]), byId).error, /Aluminium Silver: Add at least one section/);
  const input = billEditInput("sale", bill, change([{ ...rows[0], pieces: "3", feet: "" }]), byId, { requestId: "r", reason: "Recount", refundMethod: "CASH" });
  assert.deepEqual(input.items[0].sections, [{ productId: "top", pieces: 3, lengthFeet: "16" }]);
  assert.equal(billEditPreview("sale", bill, change([rows[0]]), byId).error, "");
  const added = addEditLine("sale", [], silver);
  assert.deepEqual([added[0].quantity, added[0].sections], ["", []]);
  assert.equal(addEditLine("sale", added, silver), added);
});

test("a return names the pieces and feet that come back, within what the line still holds", () => {
  assert.deepEqual(returnableLines("sale", bill)[0].sections[0], { productId: "top", name: "3 Track Top", pieces: 2, feet: 5, left: 37 });
  const back = (pieces, feet) => returnPreview("sale", bill, { l: "4" }, { l: { top: { pieces, feet } } });
  assert.deepEqual(back("1", "5").items, [{ itemId: "l", quantity: "4", sections: [{ productId: "top", pieces: 1, feet: "5" }] }]);
  assert.match(back("3", "").error, /3 Track Top: only 37 ft/);
  assert.match(back("x", "").error, /whole number/);
  // None typed is allowed: only the weight comes back.
  assert.deepEqual(returnPreview("sale", bill, { l: "4" }).items, [{ itemId: "l", quantity: "4" }]);
});

test("a bill's details list sections without weight or amount, and older bills are view-only", () => {
  assert.deepEqual([billItems("sale", bill)[0].quantity, billItems("sale", bill)[0].sections], ["10 kg", ["3 Track Top · 2 pcs + 5 ft", "Interlock"]]);
  const returned = { ...bill, items: [{ ...bill.items[0], sections: [{ ...bill.items[0].sections[0], returnedFeet: "16" }] }] };
  assert.deepEqual(billItems("sale", returned)[0].sections, ["3 Track Top · 2 pcs + 5 ft (1 pc returned)"]);
  const old = { items: [{ productId: "top", unit: "KG", quantity: "10", pieceCount: 3 }] };
  assert.equal(billItems("sale", { id: "o", ...old })[0].quantity, "10 kg (3 pcs)");
  assert.deepEqual([isOldAluminiumBill(old), isOldAluminiumBill({ items: [{ productId: "top" }] }, catalog), isOldAluminiumBill(bill, catalog)], [true, true, false]);
});

test("a purchase in bundles is edited, sent and shown bundle by bundle", () => {
  const section = (pieces) => ({ productId: "top", name: "3 Track Top", pieces, feet: "0", lengthFeet: "16", stockFeet: String(pieces * 16) });
  const item = { productId: "kg-s", quantity: "57.6", purchasePrice: "240", sections: [{ ...section(22), returnedFeet: "16" }], bundles: [{ kg: "27.5", sections: [section(12)] }, { kg: "30.1", sections: [section(10)] }] };
  const bill = { id: "p", status: "COMPLETED", total: "13824", amountPaid: "0", chargeGst: false, items: [item] };
  const form = editFormFromBill("purchase", bill);
  const products = { "kg-s": silver };
  assert.match(billEditPreview("purchase", bill, form, products).error, /^Change an item/);
  const [first, second] = form.lines[0].bundles;
  const changed = (bundles, quantity = "58") => ({ ...form, lines: [{ ...form.lines[0], quantity, bundles }] });
  assert.match(billEditPreview("purchase", bill, changed([first, { ...second, kg: "" }]), products).error, /Bundle 2: Enter its weight/);
  const body = billEditInput("purchase", bill, changed([first, { ...second, kg: "30.5" }]), products, { requestId: "r", reason: "x", refundMethod: "CASH" }).items[0];
  assert.deepEqual(body, { productId: "kg-s", quantity: "58", purchasePrice: "240.00", bundles: [{ kg: "27.5", sections: [{ productId: "top", pieces: 12, lengthFeet: "16" }] }, { kg: "30.5", sections: [{ productId: "top", pieces: 10, lengthFeet: "16" }] }] });
  const [shown] = billItems("purchase", bill);
  assert.deepEqual(shown.bundles.map((b) => b.title), ["Bundle 1 · 27.5 kg", "Bundle 2 · 30.1 kg"]);
  assert.match(shown.sections[0], /^3 Track Top: .*returned/);
});
