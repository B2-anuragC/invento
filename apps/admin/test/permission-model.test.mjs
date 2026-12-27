import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS } from "@invento/shared";
import { missingNeeds, missingNeedsMessages, permissionGroups, permissionLabel, permissionNeeds, tickPermission } from "../src/permission-model.ts";

test("every permission has a readable label", () => {
  for (const p of PERMISSIONS) assert.notEqual(permissionLabel(p), p, p);
  assert.equal(permissionLabel("sales.create"), "Make sales");
  assert.equal(permissionLabel("unknown.key"), "unknown.key");
});

test("groups hold every permission once, by area", () => {
  const groups = permissionGroups();
  assert.deepEqual(groups.flatMap((g) => g.permissions), [...PERMISSIONS]);
  assert.equal(groups.find((g) => g.area === "sales").label, "Sales");
});

test("making sales needs the screens it loads", () => {
  assert.deepEqual(new Set(permissionNeeds("sales.create")), new Set(["sales.view", "products.view", "customers.view", "business.view"]));
  assert.deepEqual(new Set(permissionNeeds("purchases.create")), new Set(["purchases.view", "products.view", "suppliers.view"]));
  assert.ok(permissionNeeds("purchases.payments").includes("pricing.view"));
  assert.deepEqual(permissionNeeds("products.view"), []);
});

test("ticking a permission ticks what it needs, within what the editor may give", () => {
  assert.deepEqual(new Set(tickPermission([], "sales.create")), new Set(["sales.create", "sales.view", "products.view", "customers.view", "business.view"]));
  assert.deepEqual(tickPermission(["products.view"], "products.create"), ["products.view", "products.create"]);
  const noCustomers = tickPermission([], "sales.create", (p) => p !== "customers.view");
  assert.equal(noCustomers.includes("customers.view"), false);
  assert.deepEqual(missingNeedsMessages(noCustomers), ["Make sales also needs See customers."]);
});

test("warns when a needed permission is unticked", () => {
  assert.deepEqual(missingNeeds(["sales.create", "sales.view", "business.view"]), [{ permission: "sales.create", needs: ["products.view", "customers.view"] }]);
  assert.deepEqual(missingNeedsMessages(["sales.create", "sales.view", "business.view"]), ["Make sales also needs See products and See customers."]);
});

test("the built-in roles have every permission they need", () => {
  for (const [role, permissions] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) assert.deepEqual(missingNeeds(permissions), [], role);
});
