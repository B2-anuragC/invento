# Task: Shop activity log (and less audit noise)

Branch: `feature/activity-log` · Companion docs: [test-cases.md](test-cases.md), [result.md](result.md)

## 1. Goal

Owners can see **who did what, and when** in their shop: one short line per important action (a sale created, a product edited, a purchase entered, stock adjusted). They don't see every page view or a full copy of each record. At the same time, the security audit log stops recording reads, so the entries that matter can be found.

## 2. Problem today

| Finding | Evidence |
|---|---|
| 845 of 865 audit rows (local DB) are reads, not actions | `PLATFORM_DATA_READ` 323 (every platform-admin GET), `BUSINESS_SUPPORT_ACCESS` 522 with method GET (every request a platform admin makes inside a shop) |
| Opening the audit log itself writes audit rows | [platform-admin.guard.ts:22](../../../apps/api/src/platform-admin/platform-admin.guard.ts#L22) logs every GET, including `/platform-admin/audit-logs` |
| Shop actions are not logged at all | No log line for sales, purchases, products, stock, customers, suppliers or settings |
| The shop's audit panel shows raw IDs | `BusinessAudit` in [access-management.tsx](../../../apps/admin/src/access-management.tsx) prints `Actor cm…` and `Target cm…` |

## 3. Decisions (agreed with the product owner)

| # | Decision |
|---|---|
| D1 | **No read logging.** Remove `PLATFORM_DATA_READ`. Platform support access writes `BUSINESS_SUPPORT_ACCESS` **only for changes** (any method other than GET, HEAD or OPTIONS), and the "fails closed if the audit can't be saved" rule still applies to those. Reads by platform admins are not recorded. This is a deliberate change from the earlier design ([AUTHORIZATION.md](../../AUTHORIZATION.md)). |
| D2 | **Delete the existing read rows** in a migration: `PLATFORM_DATA_READ`, and `BUSINESS_SUPPORT_ACCESS` whose `next.method` is GET or HEAD. Support rows for changes are kept: the queued-upload check reads them by id ([file.processor.ts](../../../apps/api/src/files/file.processor.ts)). This is permanent and will also run on production at the next deploy. |
| D3 | **A new `ActivityLog` table, separate from `PlatformAuditLog`.** The security log keeps access, role, membership and platform events with previous/next values. The activity log is a plain list of business actions for owners. |
| D4 | **One line per action:** who, when, an action code, the record type and id, and a **summary of at most 300 characters**. No payload or full before/after copy. Edits list only the **names** of the fields that changed (*"changed: selling price, GST rate"*), not their values. Exception: stock quantities and money totals, which are the point of those entries. |
| D5 | **Written in the same transaction as the action.** If the action is rolled back, so is its line. If the line can't be written, the action fails. Idempotent replays (`requestId`, sync `operationId`) write no second line. |
| D6 | **Platform support changes are marked** (`viaSupport = true`), shown as *"(platform support)"*. |
| D7 | **Visible to `audit.view`** (OWNER and ADMIN by default). It is a new **Activity** tab in the shop workspace, with Type and Person filters and **Load more** (50 per page, newest first). |
| D8 | **Mobile is covered by the server.** Phone bills (`POST /sales`, offline queue) and synced products, customers, suppliers and opening stock (`/sync/push`) go through the same services, so they are logged with no app change. |

### Actions logged

| Type | Actions (code → label) | Summary example |
|---|---|---|
| Sale | `SALE_CREATED` Created sale · `SALE_UPDATED` Edited sale details · `SALE_ITEMS_EDITED` Edited sale items · `SALE_CANCELLED` Cancelled sale · `SALE_RETURNED` Recorded sales return · `SALE_PAYMENT` Recorded payment | `INV/2026-27/0012 · ₹1,250.00 · Ravi Traders` |
| Purchase | the same set with `PURCHASE_` | `PUR/2026-27/0004 · ₹18,400.00 · Shree Metals` |
| Product | `PRODUCT_CREATED` · `PRODUCT_UPDATED` · `PRODUCT_DEACTIVATED` | `Rice 1kg (RICE-001) · changed: selling price, GST rate` |
| Stock | `STOCK_OPENING` Opening stock · `STOCK_ADJUSTED` Adjusted stock | `Rice 1kg (RICE-001) · Damaged −2 kg · stock 10 → 8 kg` |
| Customer / Supplier | `*_CREATED` · `*_UPDATED` · `*_DEACTIVATED` | `Ravi Traders · changed: phone, address` |
| Settings | `SETTINGS_UPDATED` | `changed: GSTIN, invoice prefix` |

Team, role and pricing-visibility changes stay in the security log only ("Recent access changes"), as today.

## 4. Changes by area

### `packages/shared`
- `src/activity.ts`: `ACTIVITY_ACTIONS` (code → label), `ACTIVITY_TYPES` (filter list with labels), `activityLabel(code)`. Spec alongside.

### `apps/api`
- **Prisma:** model `ActivityLog` (`id, businessId → Business (cascade), actorId, viaSupport, action, entityType, entityId, summary, createdAt`), indexed `(businessId, createdAt, id)`, `(businessId, entityType, createdAt)` and `(businessId, actorId, createdAt)`. Migration `20261115000000_activity_log` creates it and runs the D2 delete.
- **`src/activity/`:**
  - `activity-log.ts`: `recordActivity(client, entry)` sets `viaSupport` from `supportAccess` and caps the summary at 300 characters. `inTransaction(prisma, fn)` reuses the caller's transaction when it is given a transaction client (mobile sync passes `tx as PrismaService`).
  - `activity-summary.ts`: pure summary builders and `changedFields(before, input, labels)`.
  - `activity.service.ts`, `activity.controller.ts`, `activity.module.ts`: `GET /activity?type=&actorId=&cursor=&limit=` → `{ items, nextCursor, actors }`. `actors` (everyone who appears in this shop's log, with names) only on the first page.
- **Write paths** (each records its line inside its transaction): products `create/update/deactivate`; customers and suppliers `create/update/deactivate`; inventory `recordOpeningStock` (covers HTTP and sync) and `adjust`; sales and purchases `create`, `update`, `recordPayment`; the shared `cancelTransaction`, `recordReturn` and `applyBillEdit`; businesses `update`.
- **Guards:** remove `PLATFORM_DATA_READ` from `PlatformAdminGuard`. `BusinessPermissionGuard` writes `BUSINESS_SUPPORT_ACCESS` only for changes, and still sets the support scope (without `auditId`) for reads. `operationPermission('ActivityController', 'list')` → `audit.view`.

### `apps/admin`
- `src/activity-model.ts` (pure): query string, row view-model (label, who, *(platform support)*, date), merging pages.
- `src/activity-log.tsx`: the **Activity** tab.
- `src/shop.tsx`: the tab (permission `audit.view`). `src/page-title.ts`: covered by the existing section label.

### Docs
- [AUTHORIZATION.md](../../AUTHORIZATION.md): D1 and the Activity endpoint. [apps/admin/README.md](../../../apps/admin/README.md): replace "Business-wide recent-activity history is unavailable". [DATABASE.md](../../DATABASE.md): `ActivityLog`. [STATUS.md](../../STATUS.md): the entry.

## 5. Out of scope
- Showing before/after values, exporting the log, retention or automatic clean-up, and per-record history on each record's own page (the `entityType` + `entityId` index makes that cheap later).
- Logging reads, sign-ins or failed attempts in the activity log.
- Changing the platform Audit page, other than it no longer filling up with reads.

## 6. Risks
| Risk | Handling |
|---|---|
| Logging slows or breaks a sale | One small insert in the existing transaction. Covered by the existing sales and purchase specs and e2e. |
| Sync's transaction client has no `$transaction` | `inTransaction` detects it (ACT-04). |
| Deleting audit rows removes a needed record | Only GET/HEAD support rows and platform reads are deleted. Change rows are kept, and the upload worker reads only those. |
| Less evidence of admin viewing | Accepted by the product owner (D1). Admin changes are still logged twice: security log and activity line marked *platform support*. |
