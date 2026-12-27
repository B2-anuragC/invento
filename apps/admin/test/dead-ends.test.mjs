import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { SHOP_ID_RULE_MESSAGE } from "@invento/shared";
import { shopIdHint } from "../src/registration.ts";
import { restoreFailure } from "../src/restore-retry.ts";
import { addMemberError } from "../src/access-errors.ts";
import { remainingRecords } from "../src/import-retry.ts";
import { api, clearSession, confirmEmailVerification, loadAccount, login, sendEmailVerification } from "../src/api.ts";

test("a shop name with no Latin letters asks for a shop ID", () => {
  assert.equal(shopIdHint("", ""), "");
  assert.equal(shopIdHint("Shree Hardware", "shree-hardware"), "");
  assert.ok(shopIdHint("श्री हार्डवेयर", "").startsWith(SHOP_ID_RULE_MESSAGE));
  assert.ok(shopIdHint("श्री", "a").startsWith(SHOP_ID_RULE_MESSAGE));
  assert.equal(shopIdHint("श्री", "shree"), "");
});

test("a lost upload means choosing the file again; a full shop means a new shop", () => {
  assert.deepEqual(restoreFailure({ message: "This upload has expired. Choose the backup file again.", status: 404 }), {
    message: "This upload has expired. Choose the backup file again.",
    chooseAgain: true,
    shopHasData: false,
  });
  const full = restoreFailure({ message: "This shop already has data. Restore the backup as a new shop instead.", status: 409 });
  assert.equal(full.chooseAgain, false);
  assert.equal(full.shopHasData, true);
  assert.deepEqual(restoreFailure({ message: "Could not reach Invento.", status: undefined }), { message: "Could not reach Invento.", chooseAgain: false, shopHasData: false });
});

test("an unverified member's email explains what unblocks it", () => {
  const refused = "This person needs to verify their email in Invento before they can be added.";
  assert.equal(addMemberError(refused), `${refused} Ask them to sign in to Invento and verify their email, then try again.`);
  assert.equal(addMemberError("No account uses this email."), "No account uses this email.");
});

test("carrying on an import sends only the records not answered yet", () => {
  const records = [{ row: 2 }, { row: 3 }, { rows: [4, 5] }, { rows: [6] }];
  const results = [
    { status: "created", rows: [2] },
    { status: "error", rows: [3], message: "Bad" },
  ];
  assert.deepEqual(remainingRecords(records, results), [{ rows: [4, 5] }, { rows: [6] }]);
  assert.deepEqual(remainingRecords(records, []), records);
});

const reply = (status, data) => new Response(JSON.stringify(status < 400 ? { success: true, data } : data), { status, headers: { "Content-Type": "application/json" } });
let calls;
let routes;
beforeEach(() => {
  calls = [];
  routes = {};
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const route = routes[`${call.method} ${call.url}`];
    if (!route) throw new Error(`Unexpected ${call.method} ${call.url}`);
    return route(call);
  };
});
afterEach(() => clearSession());

test("verifies the signed-in email with a code", async () => {
  routes["POST /api/auth/login"] = () => reply(201, { accessToken: "a", refreshToken: "r" });
  routes["GET /api/auth/panel-access"] = () => reply(200, { isPlatformAdmin: false, shops: [] });
  routes["GET /api/auth/me"] = () => reply(200, { id: "u1", name: "A", email: "a@example.test", emailVerified: false });
  routes["POST /api/auth/verify-email/send"] = () => reply(201, { sent: true, emailVerified: false });
  routes["POST /api/auth/verify-email/confirm"] = () => reply(201, { emailVerified: true });
  await login("a@example.test", "Valid#Pass1");
  assert.equal((await loadAccount()).emailVerified, false);
  assert.deepEqual(await sendEmailVerification(), { sent: true, emailVerified: false });
  assert.deepEqual(await confirmEmailVerification(" 123456 "), { emailVerified: true });
  assert.deepEqual(calls.at(-1).body, { code: "123456" });
});

test("a permission refusal is shown as the server words it", async () => {
  routes["GET /api/customers"] = () => reply(403, { success: false, error: { message: "Permission required: See customers." } });
  await assert.rejects(api("/customers"), { message: "Permission required: See customers.", status: 403 });
});
