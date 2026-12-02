# Test cases: Shop activity log

Use with [task.md](task.md). Write each group's tests before the code it covers.

| Layer | Runner | File(s) | Command |
|---|---|---|---|
| Shared | vitest | `packages/shared/src/activity.spec.ts` | `npm run test:shared` |
| API unit | vitest | `apps/api/src/activity/*.spec.ts`, updated service specs | `npm run test:api` |
| API e2e | vitest + Postgres | `apps/api/test/authorization.e2e-spec.ts` (updated), `test/activity.e2e-spec.ts` | `RUN_DATABASE_TESTS=1` runner |
| Web unit | node:test | `apps/admin/test/activity-model.test.mjs` | `npm run test:admin` |
| Web UI | manual / browser | §5 | `npm run dev:api` + `npm run dev:admin` |

## 1. Shared
| ID | Case | Then |
|---|---|---|
| SH-ACT-01 | Every code in `ACTIVITY_ACTIONS` | Has a non-empty label and a type found in `ACTIVITY_TYPES` |
| SH-ACT-02 | `activityLabel('SALE_CREATED')`; unknown code `X_Y` | `Created sale`; `X Y` (readable fallback, no crash) |
| SH-ACT-03 | `ACTIVITY_TYPES` | sale, purchase, product, stock, customer, supplier, settings, in that order |

## 2. API: helpers
| ID | Case | Then |
|---|---|---|
| ACT-01 | `recordActivity` with no support scope | `viaSupport: false`; the summary is stored |
| ACT-02 | Inside `supportAccess.run({ userId: actor, businessId })` | `viaSupport: true`; a scope for another user or shop → false |
| ACT-03 | A 400-character summary | Cut to 300, ending in `…` |
| ACT-04 | `inTransaction(client without $transaction, fn)` | `fn(client)` runs directly (sync path); with a normal client it uses `$transaction` |
| ACT-05 | `changedFields({ sellingPrice: '10', name: 'A' }, { sellingPrice: '12.00', name: 'A' })` | `['selling price']`: decimals compared by value, unchanged and missing fields ignored |
| ACT-06 | `money('1250')` | `₹1,250.00`, Indian grouping: `₹12,50,000.00` |
| ACT-07 | Sale summary with the walk-in customer; with no document number | `INV/… · ₹… · Walk-in customer`; falls back to the reference |
| ACT-08 | Stock adjust summary for `DAMAGE` 2, from 10 to 8, unit KG | `Rice (R-1) · Damaged −2 kg · stock 10 → 8 kg` (movement labels from shared) |

## 3. API: write paths (unit, mocked Prisma)
| ID | Case | Then |
|---|---|---|
| ACT-10 | Product create / update (price + GST) / deactivate | One `activityLog.create` each with the right action and the changed field names |
| ACT-11 | Product, customer, supplier or settings update that changes nothing | No line is written |
| ACT-12 | Customer and supplier create / update / deactivate | One line each |
| ACT-13 | Opening stock via HTTP and via `recordOpeningStock(…, tx)` | One `STOCK_OPENING` line, written on the given `tx` |
| ACT-14 | Stock adjust | One `STOCK_ADJUSTED` line with before and after |
| ACT-15 | Sale create | One `SALE_CREATED` line inside the sale transaction; a replayed `requestId` writes none |
| ACT-16 | Sale cancel / return / edit items / payment / details update | One line each, with the right action |
| ACT-17 | The same for purchases | One line each |
| ACT-18 | Business settings update | `SETTINGS_UPDATED` with the changed field names |
| ACT-19 | `activityLog.create` rejects | The action fails (transaction rolled back) |
| ACT-20 | All existing specs | Pass (mocks extended with `activityLog`, assertions unchanged) |

## 4. API: reading and guards
| ID | Case | Then |
|---|---|---|
| ACT-30 | `GET /activity` without `audit.view` | 403 |
| ACT-31 | 120 lines, `limit` 50 | 50 newest; `nextCursor`; the third page has 20 and `nextCursor: null` |
| ACT-32 | `type=sale`, `actorId=…` | Filtered; an unknown type → 422 (the API's validation status) |
| ACT-33 | Lines of another shop | Never returned |
| ACT-34 | First page | `actors` with id and name, no email or other fields |
| ACT-35 | Platform admin GETs on `/platform-admin/*` | No `PLATFORM_DATA_READ` row |
| ACT-36 | Platform support GET `/products` | 200, **no** `BUSINESS_SUPPORT_ACCESS` row |
| ACT-37 | Platform support PATCH `/products/:id` | One `BUSINESS_SUPPORT_ACCESS` row and one activity line with `viaSupport: true`. If the audit write fails → 500 and the product is unchanged |
| ACT-38 | Platform support file upload (POST) and the queued job | Still works (it uses the POST audit id) |
| ACT-39 | Migration on a DB with read and change rows | Read rows gone, change rows and every other action kept |

## 5. Web
| ID | Case | Then |
|---|---|---|
| WEB-ACT-01 | `activityQuery({ type: 'sale', actorId: '' }, cursor)` | `?type=sale&cursor=…`; empty values left out |
| WEB-ACT-02 | `activityRow(item)` | Label from shared; *"Anurag (platform support)"* when `viaSupport` |
| WEB-ACT-03 | `mergePages` with an overlapping item | No duplicate rows |
| WEB-ACT-UI-01 | Owner opens the shop | **Activity** tab present; a Salesperson has no tab |
| WEB-ACT-UI-02 | Create a sale, edit a product, adjust stock, then open Activity | Three lines, newest first, with correct names and summaries |
| WEB-ACT-UI-03 | Type and Person filters, **Load more** | Work; the empty state reads *"No activity yet."* |
| WEB-ACT-UI-04 | Platform Audit page after browsing several pages | No new rows from browsing |
| WEB-ACT-UI-05 | 375 px wide window, keyboard only | Usable; the table scrolls in its box |

## 6. Regression
| ID | Check |
|---|---|
| REG-ACT-01 | `npm test`, `npm run typecheck`, `npm run build` green |
| REG-ACT-02 | Phone: sale, offline sync of a product, opening stock: unchanged, and now logged |
| REG-ACT-03 | Platform admin: suspend a shop, grant access: the security log entries are unchanged |
