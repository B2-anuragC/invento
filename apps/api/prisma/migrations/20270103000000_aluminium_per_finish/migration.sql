-- AlterTable
ALTER TABLE "products" ADD COLUMN     "pieceLengthFeet" DECIMAL(6,2);

-- CreateTable
CREATE TABLE "purchase_item_sections" (
    "id" TEXT NOT NULL,
    "purchaseItemId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "pieces" INTEGER NOT NULL DEFAULT 0,
    "feet" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "lengthFeet" DECIMAL(6,2) NOT NULL,
    "stockFeet" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "purchase_item_sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_item_sections" (
    "id" TEXT NOT NULL,
    "saleItemId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "pieces" INTEGER NOT NULL DEFAULT 0,
    "feet" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "lengthFeet" DECIMAL(6,2) NOT NULL,
    "stockFeet" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "sale_item_sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_return_item_sections" (
    "id" TEXT NOT NULL,
    "returnItemId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "pieces" INTEGER NOT NULL DEFAULT 0,
    "feet" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "lengthFeet" DECIMAL(6,2) NOT NULL,
    "stockFeet" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "sale_return_item_sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_return_item_sections" (
    "id" TEXT NOT NULL,
    "returnItemId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "pieces" INTEGER NOT NULL DEFAULT 0,
    "feet" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "lengthFeet" DECIMAL(6,2) NOT NULL,
    "stockFeet" DECIMAL(18,3) NOT NULL,

    CONSTRAINT "purchase_return_item_sections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "purchase_item_sections_purchaseItemId_idx" ON "purchase_item_sections"("purchaseItemId");

-- CreateIndex
CREATE INDEX "purchase_item_sections_productId_idx" ON "purchase_item_sections"("productId");

-- CreateIndex
CREATE INDEX "sale_item_sections_saleItemId_idx" ON "sale_item_sections"("saleItemId");

-- CreateIndex
CREATE INDEX "sale_item_sections_productId_idx" ON "sale_item_sections"("productId");

-- CreateIndex
CREATE INDEX "sale_return_item_sections_returnItemId_idx" ON "sale_return_item_sections"("returnItemId");

-- CreateIndex
CREATE INDEX "sale_return_item_sections_productId_idx" ON "sale_return_item_sections"("productId");

-- CreateIndex
CREATE INDEX "purchase_return_item_sections_returnItemId_idx" ON "purchase_return_item_sections"("returnItemId");

-- CreateIndex
CREATE INDEX "purchase_return_item_sections_productId_idx" ON "purchase_return_item_sections"("productId");

-- AddForeignKey
ALTER TABLE "purchase_item_sections" ADD CONSTRAINT "purchase_item_sections_purchaseItemId_fkey" FOREIGN KEY ("purchaseItemId") REFERENCES "purchase_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_item_sections" ADD CONSTRAINT "purchase_item_sections_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_item_sections" ADD CONSTRAINT "sale_item_sections_saleItemId_fkey" FOREIGN KEY ("saleItemId") REFERENCES "sale_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_item_sections" ADD CONSTRAINT "sale_item_sections_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_return_item_sections" ADD CONSTRAINT "sale_return_item_sections_returnItemId_fkey" FOREIGN KEY ("returnItemId") REFERENCES "sale_return_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_return_item_sections" ADD CONSTRAINT "sale_return_item_sections_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_return_item_sections" ADD CONSTRAINT "purchase_return_item_sections_returnItemId_fkey" FOREIGN KEY ("returnItemId") REFERENCES "purchase_return_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_return_item_sections" ADD CONSTRAINT "purchase_return_item_sections_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Aluminium is now weighed per finish. Each finish gets its own KG product (finish set, no section),
-- which holds the finish's weighed stock, rate, cost, GST and HSN; a bill line points at it.
CREATE UNIQUE INDEX "products_finish_stock_key" ON "products"("finishId") WHERE "section" IS NULL AND "finishId" IS NOT NULL;

INSERT INTO "products" ("id", "businessId", "name", "sku", "category", "unit", "gstRate", "hsnCode", "purchasePrice", "sellingPrice", "minimumStock", "finishId", "usesFinishRate", "status", "updatedAt")
SELECT 'alu_' || f."id", f."businessId", left('Aluminium ' || f."name", 160),
       'ALU-KG-' || upper(regexp_replace(f."name", '[^A-Za-z0-9]+', '-', 'g')) || CASE WHEN EXISTS (
         SELECT 1 FROM "products" p WHERE p."businessId" = f."businessId" AND p."sku" = 'ALU-KG-' || upper(regexp_replace(f."name", '[^A-Za-z0-9]+', '-', 'g'))
       ) THEN '-' || right(f."id", 6) ELSE '' END,
       'Aluminium', 'KG',
       COALESCE((SELECT max(s."gstRate") FROM "products" s WHERE s."finishId" = f."id"), 0),
       (SELECT min(s."hsnCode") FROM "products" s WHERE s."finishId" = f."id" AND s."hsnCode" IS NOT NULL),
       COALESCE((SELECT max(s."purchasePrice") FROM "products" s WHERE s."finishId" = f."id"), 0),
       f."sellingRate", 0, f."id", true, f."status", CURRENT_TIMESTAMP
FROM "aluminium_finishes" f;

-- Its weighed stock starts as the total of the finish's sections.
INSERT INTO "inventories" ("id", "businessId", "productId", "quantity", "updatedAt")
SELECT 'inv_alu_' || f."id", f."businessId", 'alu_' || f."id",
       COALESCE((SELECT sum(i."quantity") FROM "inventories" i JOIN "products" s ON s."id" = i."productId" WHERE s."finishId" = f."id" AND s."section" IS NOT NULL), 0),
       CURRENT_TIMESTAMP
FROM "aluminium_finishes" f;

-- A section is stocked in feet from now on: pieces × full length (16 ft until changed).
UPDATE "inventories" i SET "quantity" = COALESCE(i."pieceCount", 0) * 16, "pieceCount" = NULL, "updatedAt" = CURRENT_TIMESTAMP
FROM "products" s WHERE s."id" = i."productId" AND s."finishId" IS NOT NULL AND s."section" IS NOT NULL;

-- Its past movements too, or their kg would read as feet. Old bills keep the kg they were made with.
UPDATE "inventory_transactions" t SET "quantity" = COALESCE(t."pieceCount", 0) * 16, "balanceAfter" = COALESCE(t."pieceBalanceAfter", 0) * 16, "pieceCount" = NULL, "pieceBalanceAfter" = NULL
FROM "products" s WHERE s."id" = t."productId" AND s."finishId" IS NOT NULL AND s."section" IS NOT NULL;

UPDATE "products" SET "unit" = 'FOOT', "pieceLengthFeet" = 16, "usesFinishRate" = false, "minimumStock" = 0, "revision" = "revision" + 1, "updatedAt" = CURRENT_TIMESTAMP
WHERE "finishId" IS NOT NULL AND "section" IS NOT NULL;
