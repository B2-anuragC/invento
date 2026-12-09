# Test cases: Scan a handwritten sale bill

Use with [task.md](task.md).

| Layer | Runner | File(s) | Command |
|---|---|---|---|
| Shared | vitest | `packages/shared/src/sale-scan.spec.ts` | `npm run test:shared` |
| API unit | vitest | `apps/api/src/sale-scans/*.spec.ts`, `src/access/permission-policy.spec.ts` | `npm run test:api` |
| Mobile unit | vitest | `apps/mobile/services/bill-scan.spec.ts`, `scan-handoff.spec.ts` | `npm run test:mobile` |
| End to end | manual, real bills | §4 | `npm run dev` with `ANTHROPIC_API_KEY` set |

## 1. Shared
| ID | Case | Then |
|---|---|---|
| SCAN-SH-01 | `confidenceBand` at 0.99 / 0.95 / 0.70 / 0.69 | confident / check / check / pick |
| SCAN-SH-02 | Lines 20×45 and 5×110 against written 1450, 1450.80, 1550 | quiet, quiet (within ₹1), a warning naming both amounts |

## 2. API
| ID | Case | Then |
|---|---|---|
| SCAN-01 | Exact name or SKU | matched `exact`, confidence = read confidence |
| SCAN-02 | `toor-dal`, `tur dal` | `name`; `fuzzy` below 0.95 |
| SCAN-03 | `chawal` with catalogue pick Rice | `ai` match; an index outside the catalogue is ignored |
| SCAN-04 | Devanagari name | vowel signs kept (`चावल`) |
| SCAN-05 | Written unit GRAM, product has a GRAM option | that option is chosen |
| SCAN-06 | Scan of a valid sale photo | lines with 0–1 boxes, written date/customer/total, no sale created |
| SCAN-07 | A product photo, another business's file | 400, reader not called |
| SCAN-08 | VIEWER role | 403 |
| SCAN-09 | No API key | 503 |
| SCAN-10 | Reader says not a bill | 422 |
| SCAN-11 | 21st scan in a minute | 429 for that person only; allowed again after a minute |
| SCAN-12 | Line missing its quantity | confidence below 0.70 |
| SCAN-13 | `SaleScansController.scan` | `sales.create` in the permission policy |

## 3. Mobile
| ID | Case | Then |
|---|---|---|
| SCAN-M-01 | Matched line | written qty and rate; rate from amount ÷ qty; else the product price |
| SCAN-M-02 | 500 GRAM @ 0.06 for a KG product | 0.5 kg @ 60.00, note "500 g → 0.5 kg" |
| SCAN-M-03 | Status by band; "Looks right" | ready / check / pick → ready once confirmed |
| SCAN-M-04 | 1.5 pieces, empty price, no product | the matching error; blocks Continue |
| SCAN-M-05 | Same product at the same price twice | merged into one quick-sale line; different price stays separate |
| SCAN-M-06 | Box on a letterboxed image | correct left/top/size |
| SCAN-M-07 | SKU from "Surf Excel 1kg", taken "MAGGI", Hindi name | `SURF-EXCE-1KG`, `MAGGI-1`, `ITEM-1` |
| SCAN-M-08 | Hand-off read from another business | nothing; read twice → once |

## 4. End to end (real bills)
| ID | Case | Then |
|---|---|---|
| SCAN-E-01 | Neat English bill, 3–5 lines | all green, boxes on the right lines, total matches |
| SCAN-E-02 | Messy or Hinglish bill (chawal, chini, tel) | local names matched via the catalogue, amber where unsure |
| SCAN-E-03 | Bill with an item the shop doesn't have | red; create product with opening stock; line turns green |
| SCAN-E-04 | Tap a box / tap a line / enlarge | selects the line and scrolls to it / outlines the box / full screen |
| SCAN-E-05 | Continue to bill | quick sale pre-filled, photo shown on review, customer preselected if the name matches; saved sale shows the photo |
| SCAN-E-06 | Unfinished quick-sale draft exists | asks before replacing it |
| SCAN-E-07 | Activity log after saving | one "Created sale"; nothing from the scan |
| SCAN-E-08 | Airplane mode; guest shop; web | "needs an internet connection"; no Scan button; works on web |
