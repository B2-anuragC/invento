import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { clearSession, downloadName, login } from "../src/api.ts";
import { backupFileProblem, downloadBackup, restoreAsNewShop, uploadBackup } from "../src/backup-model.ts";

const json = (status, data) => new Response(JSON.stringify(status < 400 ? { success: true, data } : data), { status, headers: { "Content-Type": "application/json" } });
let calls;
let routes;
beforeEach(async () => {
  calls = [];
  routes = {
    "POST /api/auth/login": () => json(201, { accessToken: "access-1", refreshToken: "refresh-1" }),
    "GET /api/auth/panel-access": () => json(200, { isPlatformAdmin: false, shops: [] }),
  };
  globalThis.fetch = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    const call = { url: String(url), method: init.method ?? "GET", body: init.body, headers };
    calls.push(call);
    const route = routes[`${call.method} ${call.url}`];
    if (!route) throw new Error(`Unexpected ${call.method} ${call.url}`);
    return route(call);
  };
  await login("owner@example.test", "Valid#Pass1");
  calls = [];
});
afterEach(() => clearSession());

test("only a non-empty .zip under 500 MB is sent", () => {
  assert.match(backupFileProblem({ name: "shop.xlsx", size: 10 }), /\.zip file/);
  assert.equal(backupFileProblem({ name: "shop.zip", size: 0 }), "This file is empty.");
  assert.match(backupFileProblem({ name: "shop.zip", size: 600 * 1024 * 1024 }), /500 MB/);
  assert.equal(backupFileProblem({ name: "Invento-Shop.ZIP", size: 10 }), null);
});

test("the backup downloads as a file for the selected shop, named by the server", async () => {
  routes["GET /api/backup/export"] = () => new Response(new Uint8Array([80, 75, 3, 4]), { status: 200, headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="invento-asha-2026-12-26.zip"' } });
  const { blob, name } = await downloadBackup({ id: "shop-1", slug: "asha" });
  assert.equal(name, "invento-asha-2026-12-26.zip");
  assert.equal(blob.size, 4);
  assert.equal(calls[0].headers.get("X-Business-Id"), "shop-1");
  assert.equal(calls[0].headers.get("Authorization"), "Bearer access-1");
});

test("a refused download shows the server's message", async () => {
  routes["GET /api/backup/export"] = () => json(403, { success: false, error: { message: "Only the shop owner can download or restore a full backup." } });
  await assert.rejects(downloadBackup({ id: "shop-1" }), { message: "Only the shop owner can download or restore a full backup." });
});

test("a download renews an expired session once", async () => {
  let first = true;
  routes["GET /api/backup/export"] = () => (first ? ((first = false), json(401, {})) : new Response("zip", { status: 200 }));
  routes["POST /api/auth/refresh"] = () => json(201, { accessToken: "access-2", refreshToken: "refresh-2" });
  const { name } = await downloadBackup({ id: "shop-1", slug: "asha" });
  assert.match(name, /^invento-asha-\d{4}-\d{2}-\d{2}\.zip$/);
  assert.equal(calls.at(-1).headers.get("Authorization"), "Bearer access-2");
});

test("an upload is sent as a form, without a JSON content type", async () => {
  routes["POST /api/backup/imports"] = () => json(200, { importId: "imp-1" });
  assert.deepEqual(await uploadBackup(new Blob(["zip"]), "shop.zip"), { importId: "imp-1" });
  assert.ok(calls[0].body instanceof FormData);
  assert.equal(calls[0].headers.get("Content-Type"), null);
  assert.equal(calls[0].body.get("file").name, "shop.zip");
});

test("restoring as a new shop refreshes the shop list", async () => {
  routes["POST /api/backup/imports/imp%2F1/restore"] = (call) => json(200, { businessId: "new-1", name: "Asha Copy", slug: JSON.parse(call.body).slug });
  routes["GET /api/auth/panel-access"] = () => json(200, { isPlatformAdmin: false, shops: [{ id: "new-1", name: "Asha Copy", slug: "asha-copy" }] });
  const { shop, access } = await restoreAsNewShop("imp/1", "  Asha Copy ", "asha-copy");
  assert.deepEqual(shop, { id: "new-1", name: "Asha Copy", slug: "asha-copy" });
  assert.equal(access.shops.length, 1);
  assert.deepEqual(JSON.parse(calls[0].body), { target: "new", name: "Asha Copy", slug: "asha-copy" });
});

test("a download name falls back when the server sends none", () => {
  assert.equal(downloadName(new Response(""), "x.zip"), "x.zip");
});
