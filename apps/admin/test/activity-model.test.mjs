import { test } from "node:test";
import assert from "node:assert/strict";
import { activityPath, activityRow, mergePages } from "../src/activity-model.ts";

test("builds the query, leaving out empty filters (WEB-ACT-01)", () => {
  assert.equal(activityPath({ type: "", actorId: "" }), "/activity");
  assert.equal(activityPath({ type: "sale", actorId: "" }, "a050"), "/activity?type=sale&cursor=a050");
  assert.equal(activityPath({ type: "", actorId: "u 1" }), "/activity?actorId=u+1");
});

test("shows the action label and who acted, marking platform support (WEB-ACT-02)", () => {
  const item = { id: "a1", createdAt: "2026-11-15T09:30:00.000Z", action: "SALE_CREATED", entityType: "sale", entityId: "s1", summary: "INV/2026-27/0012 · ₹1,250.00 · Ravi Traders", viaSupport: false, actor: { id: "u1", name: "Anurag" } };
  const row = activityRow(item);
  assert.equal(row.action, "Created sale");
  assert.equal(row.who, "Anurag");
  assert.equal(row.summary, item.summary);
  assert.match(row.when, /15 Nov 2026/);
  assert.equal(activityRow({ ...item, viaSupport: true }).who, "Anurag (platform support)");
  assert.equal(activityRow({ ...item, action: "NEW_THING" }).action, "NEW THING");
});

test("adds a page without repeating rows already shown (WEB-ACT-03)", () => {
  const a = { id: "a3" }, b = { id: "a2" }, c = { id: "a1" };
  assert.deepEqual(mergePages([a, b], [b, c]).map((r) => r.id), ["a3", "a2", "a1"]);
});
