import { test } from "node:test";
import assert from "node:assert/strict";
import { entryRoute, guardRoute, networkErrorMessage } from "../src/registration.ts";

const member = (n) => ({ isPlatformAdmin: false, shops: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `S${i}`, slug: `s${i}` })) });
const admin = { isPlatformAdmin: true, shops: [] };

test("sends each account to its first page", () => {
  assert.equal(entryRoute(admin), "/overview");
  assert.equal(entryRoute(member(0)), "/setup");
  assert.equal(entryRoute(member(1)), "/shops");
});

test("lets signed-out visitors reach only sign-in and create account", () => {
  assert.equal(guardRoute("/register", null), "/register");
  assert.equal(guardRoute("/setup", null), "/login");
  assert.equal(guardRoute("/shops/x", null), "/login");
});

test("sends signed-in accounts away from create account and sign-in", () => {
  assert.equal(guardRoute("/register", member(2)), "/shops");
  assert.equal(guardRoute("/register", member(0)), "/setup");
  assert.equal(guardRoute("/register", admin), "/overview");
  assert.equal(guardRoute("/login", member(2)), "/shops");
  assert.equal(guardRoute("/login", admin), "/overview");
});

test("keeps a member without a shop on setup", () => {
  for (const route of ["/shops", "/shops/x", "/register", "/overview", "/setup"]) assert.equal(guardRoute(route, member(0)), "/setup");
});

test("offers setup to members, never to platform admins", () => {
  assert.equal(guardRoute("/setup", member(2)), "/setup");
  assert.equal(guardRoute("/setup", admin), "/overview");
});

test("leaves every other signed-in route as it is", () => {
  assert.equal(guardRoute("/overview", admin), "/overview");
  assert.equal(guardRoute("/businesses/b1", admin), "/businesses/b1");
  assert.equal(guardRoute("/shops/s1/products", member(1)), "/shops/s1/products");
});

test("says when Invento cannot be reached", () => {
  assert.equal(networkErrorMessage(new TypeError("Failed to fetch")), "Could not reach Invento. Check your connection and try again.");
  assert.equal(networkErrorMessage(new Error("An account with this email already exists.")), "An account with this email already exists.");
});
