# Result: Shop activity log (definition of done)

Tick every box. Test IDs refer to [test-cases.md](test-cases.md).

## Outcomes
- [x] Owners and admins see a shop **Activity** tab: one line per sale, purchase, product, stock, customer, supplier and settings action, with who and when (ACT-10…18, E2E `activity.e2e-spec.ts`). *The browser check WEB-ACT-UI-01…02 is still to do (see below).*
- [x] Lines are short: edits name the changed fields and never copy whole records (D4, ACT-05, ACT-10)
- [x] Filter by type and person; load older lines (ACT-31…32, WEB-ACT-01, WEB-ACT-03)
- [ ] Phone and offline-sync actions are logged too (D8). Covered by code path (sync calls the same services, and `inTransaction` joins the sync transaction, ACT-04, ACT-13). **Not yet run end to end from a phone** (REG-ACT-02).
- [x] Platform-support changes are marked (ACT-02, ACT-37 in `authorization.e2e-spec.ts`)
- [x] A line is saved only when its action is, and never twice (ACT-15 HTTP replay in e2e, ACT-19)
- [x] Reads are no longer written to the audit log (ACT-35, ACT-36)
- [x] Old read rows deleted; change rows kept (ACT-39 e2e, local DB counts below). *ACT-38 (a queued support upload still works) is not re-tested: the POST audit row it reads is unchanged.*
- [x] Other shops' lines are never visible (ACT-33 unit + e2e)

## Quality gates
- [x] `npm test` (shared 109, api 319, mobile 322, admin 93) and `npm run typecheck` green; API lint clean; admin build OK (REG-ACT-01)
- [x] Migration applied to the local DB; row counts before and after recorded below
- [x] Docs updated: AUTHORIZATION, admin README, DATABASE, STATUS
- [ ] Browser checks WEB-ACT-UI-01…05 (Claude in Chrome was not connected; to do by hand or once it is)
- [ ] `authorization.e2e-spec.ts` (ACT-36/37) run with `scripts/test-authorization.mjs --database <…_test>`: written, **not yet run** (needs a `_test` database)

## Recorded results
| Measure | Value |
|---|---|
| Audit rows before → after the migration (local dev DB) | 873 → 20. Removed: `PLATFORM_DATA_READ` 331 and `BUSINESS_SUPPORT_ACCESS` (GET) 522. Kept: the 1 support change (POST) and all 19 other action rows. |
| DB e2e (`invento_phase8_verify`) | `activity.e2e-spec.ts` 3/3 pass. `sales.e2e-spec.ts` has 2–4 failures that vary between runs **and are the same on the code before this change** (pre-existing; the suite shares state in the verify DB). |
| Tests (shared / api / mobile / admin) | 109 / 319 / 322 / 93, all passing |
