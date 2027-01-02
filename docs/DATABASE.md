# Invento — Database Design Principles

## Database

PostgreSQL is the primary database.

Prisma is the ORM.

## Core Entities

```text
Business
User
BusinessUser
RefreshToken
Product

Product
ProductAlias

Supplier
Customer

Purchase
PurchaseItem

Sale
SaleItem

Inventory
InventoryTransaction

StockAdjustment

AIDocument
AIDocumentItem
AIProductMatch

AuditLog
ActivityLog
```

`ActivityLog` (`activity_logs`) holds one short line per business action in a
shop (who, when, action code, record type and id, a summary of at most 300
characters). It is written in the same transaction as the action and deleted
with its business. It never stores payloads or before/after values; the
security audit log (`platform_audit_logs`) keeps access and platform events.

Products may have an optional business-entered category. Purchase-price visibility
is controlled by a business setting and must be enforced in API responses, not
only by hiding values in the app.

## Multi-Tenant Rule

Business-owned records should contain `business_id`.

Examples:

- Product
- Supplier
- Customer
- Purchase
- Sale
- Inventory
- InventoryTransaction

Always enforce business ownership at the service/authorization layer.

Authentication credentials are stored as salted scrypt password hashes.
Refresh tokens are stored only as HMAC hashes, are single-use during refresh,
and can be revoked on logout.

## Inventory Source of Truth

Inventory transactions are immutable business events.

Example:

```text
Opening Stock  +100
Purchase        +50
Sale            -20
Damage           -5
Return          +10
--------------------
Current         135
```

The `inventories` table may store current stock for fast reads, but it is not
the historical source of truth.

## Transaction Types

Potential transaction types:

- PURCHASE
- SALE
- RETURN_IN
- RETURN_OUT
- ADJUSTMENT_IN
- ADJUSTMENT_OUT
- DAMAGE
- EXPIRED

The exact enum can evolve with requirements.

## Money

Use PostgreSQL `NUMERIC`, not floating point.

Suggested:

```text
NUMERIC(12,2)
```

for monetary values.

## Catalog Categories and Price Visibility

`Product.category` is optional free text so businesses can organize their catalog
without a global category taxonomy. Category filtering and search remain scoped
to the authenticated business.

`Product.subcategory` is the kind within the category (Glass › One way, Hardware ›
Screws): optional free text as well, offered from what the category's other
products already use. Aluminium sections leave it empty; their finish plays that part.

On a phone, purchase costs are also hidden until someone switches on "Show purchase
prices on this phone" (Profile), which asks for the phone's own lock when it has
one. The switch lives on the phone only and is never synced; it removes
`pricing.view` from the permissions the app works with, so every screen hides
costs the same way it does for a role without that permission.

`Business.membersCanViewPurchasePrice` defaults to `true` to preserve existing
behavior. When disabled, `MEMBER` API responses omit product purchase prices and
purchase totals and unit-cost details. `OWNER` and `ADMIN` continue to see those
values, including dashboard purchase aggregates and purchase-history rows.
Updating this setting requires an active manager membership.

## Aluminium

Aluminium is weighed per finish, never per section.

- Each `AluminiumFinish` has one finish product: unit `KG`, `finishId` set, `section`
  null (a partial unique index allows one per finish). It holds the finish's kg
  stock, rate, cost, GST and HSN. Aluminium bill lines point at it, so money,
  returns and GST work as for any other product.
- A section is a product with both `finishId` and `section`. Its unit is `FOOT`,
  `Inventory.quantity` is its total feet and `pieceLengthFeet` (16 unless set) is a
  full length. Screens show pieces and leftover feet. It has no price or weight.
- The sections on a line are in `sale_item_sections`, `purchase_item_sections`,
  `sale_return_item_sections` and `purchase_return_item_sections`: pieces, cut
  feet, the piece length used and the feet moved in stock (`stockFeet`).
- `purchase_items.bundles` (JSON, nullable) keeps a purchase line that came in more
  than one bundle: each bundle's kg and the sections in it. The line's quantity and
  its section rows are the bundles' totals, and only those move stock. Null when the
  line was weighed as one.
- A section's stock may go below zero (the person is warned); a finish's kg may not.
- Bills made before this have one kg line per section. They can be viewed, but not
  edited, returned or cancelled. The `pieceCount` columns are no longer written.

## Quantity

Use:

```text
NUMERIC(12,3)
```

because quantities may contain decimals.

Examples:

- 1.250 KG
- 2.500 L
- 3.750 M

## Historical Data

Do not physically delete records that are referenced by historical business
transactions.

Prefer deactivation for:

- Products
- Suppliers
- Customers

## JSONB

JSONB is appropriate for flexible AI data such as:

- Raw model output
- Extraction metadata
- Debug information

Important business data must remain relational.

## Atomic Business Operations

Purchases and sales should use database transactions.

For a purchase:

```text
Purchase
+ Purchase Items
+ Inventory Transactions
+ Inventory Projection
```

must commit atomically.

For a sale:

```text
Sale
+ Sale Items
+ Inventory Transactions
+ Inventory Projection
```

must commit atomically.

## Implemented: Inventory & InventoryTransaction (Phase 4)

```prisma
model Inventory {
  id         String   @id @default(cuid())
  businessId String
  productId  String   @unique
  quantity   Decimal  @db.Decimal(12, 3)
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt
}

model InventoryTransaction {
  id              String                   @id @default(cuid())
  businessId      String
  productId       String
  type            InventoryTransactionType
  quantity        Decimal                  @db.Decimal(12, 3)
  balanceAfter    Decimal                  @db.Decimal(12, 3)
  note            String?
  createdByUserId String
  createdAt       DateTime                 @default(now())
}

enum InventoryTransactionType {
  OPENING_STOCK
  PURCHASE
  SALE
  RETURN_IN
  RETURN_OUT
  ADJUSTMENT_IN
  ADJUSTMENT_OUT
  DAMAGE
  EXPIRED
}
```

`InventoryTransaction` rows are immutable and are the source of truth.
`Inventory` holds one row per product with the current quantity as a fast-read
projection. `quantity` on the transaction is signed (positive for inflow
types, negative for outflow types); `balanceAfter` records the resulting
projection value at the time of the transaction for auditability.

Every mutation (`apps/api/src/inventory/inventory.service.ts`) runs inside a
Prisma interactive transaction: the `Inventory` row is locked with
`SELECT ... FOR UPDATE`, the new balance is computed, and the operation is
rejected before any write if the balance would go negative. Opening stock may
only be recorded once per product (enforced by the unique `productId` index);
a second attempt is rejected as a conflict. `PURCHASE` and `SALE` are reserved
for the Purchases/Sales phases and are not written by any Phase 4 endpoint.

### Transaction composability (for Phase 5/6)

`InventoryService.applyMovement()` and `InventoryService.recordOpeningStock()`
both accept an optional `Prisma.TransactionClient` as their last argument.
When omitted, the method starts its own `$transaction` (today's standalone
behavior, used by the `/inventory/*` HTTP endpoints). When a caller passes an
existing transaction client, the row lock, negative-stock check, ledger
insert, and projection update all join that caller's transaction instead of
starting a nested one.

This lets `PurchaseService`/`SaleService` (Phase 5/6) compose
`Purchase + PurchaseItems + InventoryTransactions + Inventory projection` (or
the equivalent for a Sale) inside a single atomic `prisma.$transaction`, by
calling `inventoryService.applyMovement(input, tx)` for each line item using
the same transaction client used for the Purchase/Sale/Item writes — instead
of re-implementing stock calculation, negative-stock validation, ledger
creation, or row locking.

The inflow/outflow direction for each `InventoryTransactionType` is defined
once in `apps/api/src/inventory/inventory.movement-types.ts`
(`isInflowTransaction`) and is not duplicated anywhere else. Any future caller
(including Purchase/Sale services) must reuse this function rather than
re-deriving which transaction types increase vs. decrease stock.

## Future Schema Considerations

Potential future entities may include:

- Product price history
- Payment records
- Expenses
- Tax/GST structures
- Warehouses
- Purchase recommendations
- Business insights

Do not add these before the product requires them.

## Implemented: Suppliers & Purchases (Phase 5)

```prisma
model Supplier {
  id          String         @id @default(cuid())
  businessId  String
  name        String
  contactName String?
  phone       String?
  email       String?
  address     String?
  status      SupplierStatus @default(ACTIVE)
  createdAt   DateTime       @default(now())
  updatedAt   DateTime       @updatedAt
}

enum SupplierStatus {
  ACTIVE
  INACTIVE
}

model Purchase {
  id              String         @id @default(cuid())
  businessId      String
  supplierId      String
  invoiceNumber   String?
  purchaseDate    DateTime
  total           Decimal        @db.Decimal(14, 2)
  status          PurchaseStatus @default(COMPLETED)
  note            String?
  createdByUserId String
  createdAt       DateTime       @default(now())
  updatedAt       DateTime       @updatedAt
}

enum PurchaseStatus {
  DRAFT
  COMPLETED
  CANCELLED
}

model PurchaseItem {
  id            String   @id @default(cuid())
  purchaseId    String
  productId     String
  quantity      Decimal  @db.Decimal(12, 3)
  purchasePrice Decimal  @db.Decimal(12, 2)
  lineTotal     Decimal  @db.Decimal(14, 2)
  createdAt     DateTime @default(now())
}
```

Suppliers follow the same deactivation convention as Products: `DELETE
/suppliers/:id` sets `status = INACTIVE` rather than deleting the row, so
historical purchases remain attached to a valid (if inactive) supplier
reference (`Purchase.supplierId` has no `onDelete: Cascade`; it uses
`onDelete: Restrict` to make this explicit at the database level).
`PurchaseItem.productId` also uses `onDelete: Restrict` for the same reason —
a product referenced by historical purchase items cannot be hard-deleted.

`PurchaseService.create()` composes the entire purchase inside one
`prisma.$transaction`:

```text
prisma.$transaction(async (tx) => {
  validate supplier (active, belongs to business)
  validate every product (active, belongs to business)
  validate quantity/price (positive, no duplicate products in one purchase)
  compute lineTotal = quantity * purchasePrice, total = sum(lineTotal)
  tx.purchase.create(...)
  tx.purchaseItem.createMany(...)
  for each item: inventoryService.applyMovement({ type: PURCHASE, ... }, tx)
})
```

Every purchase item's inventory effect is applied via
`InventoryService.applyMovement(input, tx)` — the same transaction-composable
primitive documented above — passing the outer transaction client so the
Purchase row, PurchaseItems, InventoryTransactions, and Inventory projection
update all commit or roll back together. `PurchaseService` does not
recompute stock, re-lock rows, or re-derive inflow/outflow direction; it
reuses the Inventory Engine and the shared `isInflowTransaction()` utility
exclusively. Purchase totals are always computed server-side from
`quantity × purchasePrice`; client-supplied totals are never trusted.

`PATCH /purchases/:id` only updates purchase metadata (`invoiceNumber`,
`purchaseDate`, `note`). Items are changed with `PUT /purchases/:id/items`,
which moves stock by the difference and settles money in one transaction —
see ADR-015 in `DECISIONS.md` (it supersedes ADR-010).

## Implemented: Customers & Sales (Phase 6)

`Customer` mirrors Supplier contact fields and ACTIVE/INACTIVE lifecycle, with
business/status and business/name indexes. DELETE deactivates the customer.
`Sale` requires businessId, customerId, saleDate, paymentMethod and createdByUserId;
optional metadata is invoiceNumber and note. Status defaults to COMPLETED.
`SaleItem` stores productId, quantity (NUMERIC(12,3)), sellingPrice (NUMERIC(12,2))
and lineTotal (NUMERIC(14,2)); Sale.total is NUMERIC(14,2).
Customer and product references use ON DELETE RESTRICT to preserve history.

PaymentMethod values: CASH, UPI, CARD, BANK_TRANSFER, OTHER. Draft/cancelled enum
values are reserved; this phase exposes no draft, cancellation or reversal flow.

Sales validate tenant membership/role, customer/product ownership and status,
nonempty unique items, decimal precision/range, positive quantity/price, payment
method and sale date. Line totals use Decimal multiplication rounded half-up to
two places; the sale total sums those rounded lines. Overflow is rejected.

Within one outer Prisma transaction, the sale is created, then products are
processed in sorted ID order. For each product, InventoryService.applyMovement
receives SALE and the outer client. Its locked balance check rejects overselling
before the SaleItem insert. Ledger/projection writes and all sale records commit
or roll back together. SalesService does not directly read/write inventory tables
or duplicate inventory locking, stock arithmetic or direction classification.
The ledger note includes the sale ID, following the purchase audit convention.

Sale and purchase items can be edited by owners and admins (ADR-015, which
supersedes ADR-011 for items): `revision`, `editedAt`, `editedByUserId`,
`editReason` and `editRequestId` on `sales` and `purchases` record the last
edit. See STATUS.md for the resolved local
database reconciliation and isolated verification database.
