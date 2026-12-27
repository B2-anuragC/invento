import { test } from "node:test";
import assert from "node:assert/strict";
import { accessLost, keptLoadAfter, noStockNote, noStockSetUp, offerCategories, offerSummary, purchaseChoices, toggled } from "../src/workspace-model.ts";

test("a failed refresh keeps the last good data and only warns", () => {
  const loaded = keptLoadAfter({ loading: true }, { data: { role: "ADMIN" } });
  assert.deepEqual(loaded, { data: { role: "ADMIN" }, loading: false });
  assert.deepEqual(keptLoadAfter(loaded, { error: "Network error", status: 503 }), { data: { role: "ADMIN" }, stale: "Network error", loading: false });
  assert.deepEqual(keptLoadAfter(loaded, { error: "Network error" }), { data: { role: "ADMIN" }, stale: "Network error", loading: false });
});

test("a first load that fails shows the error", () => {
  assert.deepEqual(keptLoadAfter({ loading: true }, { error: "Server error", status: 500 }), { error: "Server error", loading: false });
});

test("403 and 404 mean the access ended, even with data shown", () => {
  assert.equal(accessLost(403), true);
  assert.equal(accessLost(404), true);
  assert.equal(accessLost(500), false);
  assert.equal(accessLost(undefined), false);
  assert.deepEqual(keptLoadAfter({ data: { role: "ADMIN" }, loading: false }, { error: "Business access is unavailable.", status: 403 }), { error: "Business access is unavailable.", lost: true, loading: false });
});

test("products without a stock record are marked, unknown ones are not", () => {
  assert.equal(noStockSetUp({ stockSetUp: false }), true);
  assert.equal(noStockSetUp({ stockSetUp: true }), false);
  assert.equal(noStockSetUp({}), false);
  assert.equal(noStockNote({ name: "Rice", stockSetUp: false }), "Rice has no opening stock yet. Record its opening stock first: on the product's page in the app, or Inventory › Stock action › Opening stock on the web.");
  assert.equal(noStockNote({ name: "Rice", stockSetUp: true }), "");
});

test("a purchase picker lists only active products the supplier offers", () => {
  const products = [
    { id: "a", category: "Glass" },
    { id: "b", category: "Hardware" },
    { id: "c", category: null },
    { id: "d", category: "Glass", status: "INACTIVE" },
  ];
  assert.deepEqual(purchaseChoices(products, null).map((p) => p.id), ["a", "b", "c"]);
  assert.deepEqual(purchaseChoices(products, {}).map((p) => p.id), ["a", "b", "c"]);
  assert.deepEqual(purchaseChoices(products, { categories: ["Glass"], productIds: ["c"] }).map((p) => p.id), ["a", "c"]);
  assert.deepEqual(purchaseChoices(products, { productIds: ["z"] }), []);
});

test("supplier list editing keeps entries it does not show", () => {
  assert.deepEqual(offerCategories([{ category: "Hardware" }, { category: "Glass" }, { category: "" }, {}, { category: "Glass" }], ["Old"]), ["Glass", "Hardware", "Old"]);
  assert.deepEqual(toggled(["hidden", "a"], "b", true), ["hidden", "a", "b"]);
  assert.deepEqual(toggled(["hidden", "a"], "a", false), ["hidden"]);
  assert.deepEqual(toggled(["a"], "a", true), ["a"]);
  assert.equal(offerSummary({ categories: [], productIds: [] }), "No list: every product can be bought from this supplier.");
  assert.equal(offerSummary({ categories: ["Glass"], productIds: ["a", "b"] }), "Purchases from this supplier can include: 1 category and 2 chosen products.");
});
