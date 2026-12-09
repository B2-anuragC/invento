# Task: Scan a handwritten sale bill

Branch: `feature/bill-scan` · Companion doc: [test-cases.md](test-cases.md)

## 1. Goal

Shops write sale bills by hand. Someone photographs one, and the app shows the photo with a **box over every line it read** (like Google Lens) and the items underneath, matched to the shop's products. The person fixes what is wrong, picks or creates products, and the bill opens in the normal quick sale, pre-filled and with the photo attached. **The scan itself saves nothing** (ADR-005).

## 2. Decisions (agreed with the product owner)

| # | Decision |
|---|---|
| D1 | **Sale bills only.** Purchase bills can come later. |
| D2 | **Boxes after capture**, not live in the camera. Works in Expo Go, APK builds and on web. |
| D3 | **Claude reads the bill on the server** (`claude-opus-5-5`, `ANTHROPIC_MODEL` overrides it). The photo is sent to Anthropic. With no `ANTHROPIC_API_KEY` the endpoint answers 503 and the rest of the app is unchanged. |
| D4 | **Unmatched line → pick from the closest products or create one inline**, pre-filled from the bill. With `inventory.adjust`, opening stock defaults to the bill quantity so the sale isn't blocked for lack of stock. |
| D5 | **The final step is the existing quick sale**, so offline queue, requestId, drafts, receipt and activity log are unchanged. The bill photo becomes the sale's `referenceImage`. |
| D6 | **Confidence bands** from [AI.md](../../AI.md): >0.95 matched (green), 0.70–0.95 check (amber), <0.70 choose (red). Red lines block "Continue to bill" until the person picks a product or fixes the value. |
| D7 | **Not for device-only (guest) shops**: scanning needs the server. The Sales tab hides the button there. |
| D8 | **20 scans per person per minute**, held in memory per API instance; about ₹2–4 per scan. |

## 3. Flow

```
Sales tab "Scan bill" → /sale/scan
  capture (camera or gallery, stored as a 'sale' upload)
  → POST /sale-scans { image: /files/<sha>/original }   (a local file:// photo is uploaded first)
  → review: photo + boxes ⇄ lines; change product, create product, edit qty/rate, remove line
  → "Continue to bill" → scan hand-off → /sale/quick pre-filled (+ photo, + customer if the name on the bill matches one)
  → the person records the sale as usual
```

## 4. Changes by area

### `packages/shared`
- `src/sale-scan.ts`: `SaleBillScan` / `SaleScanLine` types, `SCAN_CONFIDENCE`, `confidenceBand`, `scanLineTotal`, `linesTotalMismatch`.
- `permissions.ts`: `/sale/scan` needs `sales.create`.

### `apps/api` (`src/sale-scans/`)
- `sale-scans.controller.ts`: `POST /sale-scans` → `sales.create` (in `business-permission.guard.ts`).
- `sale-scans.service.ts`: checks the photo is a `sale` upload of this business, keeps it within Claude's image limits (`resizedSize`), sends the active catalogue (first 500 products) for local-name mapping, normalises pixel boxes to 0–1, and warns when the lines don't add up to the written total. It writes nothing.
- `bill-reader.ts`: the Anthropic SDK call, with structured output (zod), adaptive thinking at `medium` effort, and the server-side refusal fallback. Errors map to 503 (busy or not set up) and 422 (not a bill, refused, too long).
- `match-products.ts`: exact name/SKU → normalised name → bigram fuzzy → Claude's catalogue pick, with a confidence that combines reading and matching, plus a selling option by unit.
- Config: `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` (optional) in Joi, `.env.example`, `docker-compose.yml`, `render.yaml`.

### `apps/mobile`
- `app/sale/scan.tsx`: capture → reading → review screen.
- `components/bill-scan-preview.tsx`: the lens view (dimmed photo, lit boxes coloured by status, numbered, tap to select, enlarge).
- `components/scan-line-editor.tsx`: product picker (closest matches first, search, selling options) and the new-product sheet.
- `services/bill-scan.ts`: review state, unit conversion (500 g → 0.5 kg), status, quick-sale lines, box layout, SKU suggestion.
- `services/scan-handoff.ts`: passes the reviewed lines to the quick sale, for the same business only.
- `services/api.ts`: `scanSaleBill`.
- `app/sale/quick.tsx`: takes the scanned bill once loaded (asks before replacing an unfinished sale), keeps the photo in the draft and sends it as `referenceImage`.
- `app/(tabs)/sales.tsx`: the "Scan bill" button.

## 5. Not in this version
- Purchase bills; live boxes in the camera; pinch-zoom in the preview (there is a full-screen view).
- Remembering corrections as product aliases (AI.md "Product Aliases").
- Storing scans to measure correction rates on real bills.
