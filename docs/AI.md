# Invento — AI Architecture

## Purpose

AI exists to reduce manual data entry and understand messy real-world retail
input.

AI is not the source of truth for business rules.

## Core AI Flow

```text
Image / Voice
     ↓
Preprocessing
     ↓
AI Interpretation
     ↓
Structured Extraction
     ↓
Product Matching
     ↓
Confidence
     ↓
User Review
     ↓
Confirmation
     ↓
Business Transaction
     ↓
Inventory Update
```

## Bill Scanner

The system should eventually support handwritten bills.

Initial approach:

- Existing vision models
- OCR
- Document understanding
- Structured LLM extraction

Do not train a custom handwriting model initially.

### Implemented: handwritten sale bills (v1)

See [features/bill-scan/task.md](features/bill-scan/task.md).

- `POST /sale-scans` reads an uploaded sale photo with Claude (`claude-opus-5-5`,
  structured output) and returns proposed lines with a pixel box per line,
  matched to products (exact → normalised name → fuzzy → Claude's catalogue
  pick). It writes nothing.
- The app shows the photo with a box over each line (green / amber / red by
  confidence), lets the person fix lines, pick or create products, then opens
  the quick sale pre-filled, with the photo attached. The person saves the sale.
- For aluminium it reads one weight per finish and, for each section, the pieces
  and cut feet. Pieces and feet are never taken as a weight.
- `POST /sale-scans/bills` finds the separate bills on a photo (a box, name,
  date, total and item count for each) without reading any items. The app
  calls it first; when a page holds more than one bill, the person chooses one
  (or marks the area by hand) before anything is read. One bill skips the step.
- `POST /sale-scans` takes an optional `region` (fractions of the photo). The
  server then blanks the rest of the page to white before the reader sees it.
  It does not crop: a wide, short strip made Gemini place its line boxes
  wrongly. On-phone scanning sends the whole photo and names the rectangle in
  the request instead.
- Each scan is therefore two reader requests (find, then read); both count
  towards the per-minute limit.
- On the phone (Profile → Bill scan) a person can save several of their own API
  keys, Gemini or Claude, in an order they choose. A scan uses the first active
  key; when the provider refuses it (limit reached, or key not accepted) the
  next key reads the bill. Each key shows the scans and tokens Invento used on
  that phone today and this month. Keys stay in the phone's secure storage; the
  server and web panel keep using the server's own keys. Claude is called over
  plain HTTPS there, because Anthropic's SDK does not support React Native.
- Purchase bills, voice and stored aliases are not part of v1.

## Structured Output

AI should return structured information such as:

```json
{
  "items": [
    {
      "rawName": "rce",
      "quantity": 20,
      "unit": "KG",
      "unitPrice": 45
    }
  ]
}
```

## Product Matching

Matching order:

```text
Exact
 ↓
Alias
 ↓
Fuzzy
 ↓
Semantic
 ↓
AI suggestion
 ↓
User selection
```

## Product Aliases

Users may use local names, abbreviations, spelling mistakes, or language
variants.

Examples:

```text
rice
rce
rc
chawal
```

can map to one product.

User corrections should be stored as useful matching information.

## Confidence

Initial behavior:

```text
>95%
→ Highly confident, editable

70–95%
→ User verification

<70%
→ User selection required
```

These are starting assumptions and must be validated using real bills.

## Human Confirmation

AI must produce a proposal, not a final business transaction.

Required flow:

```text
AI Result
    ↓
Review/Edit
    ↓
User Confirmation
    ↓
Business Transaction
```

## Languages

Initial target:

- English
- Hindi
- Hinglish

Other Indian languages should be added based on user demand.

## Voice

Future flow:

```text
Voice
 ↓
Speech-to-text
 ↓
Structured extraction
 ↓
Product matching
 ↓
Confirmation
 ↓
Transaction
```

Example:

> Add 20 kilo rice at 45 rupees.

## AI Safety Rules

AI must not:

- Directly modify inventory
- Bypass authorization
- Decide business ownership
- Bypass validation
- Create unreviewed financial transactions

AI should assist the user, not silently act as the accounting source of truth.

## Real-World Validation

Before investing in custom models, test the system using real handwritten
bills from multiple people.

Measure:

- Correct product identification
- Correct quantity
- Correct unit
- Correct price
- Correct transaction type
- User correction rate
- End-to-end transaction correctness

Business transaction correctness matters more than raw OCR accuracy.
