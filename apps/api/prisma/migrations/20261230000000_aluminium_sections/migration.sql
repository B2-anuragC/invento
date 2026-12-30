-- AlterTable
ALTER TABLE "products" ADD COLUMN     "finishId" TEXT,
ADD COLUMN     "section" TEXT,
ADD COLUMN     "usesFinishRate" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "inventories" ADD COLUMN     "pieceCount" INTEGER;

-- AlterTable
ALTER TABLE "inventory_transactions" ADD COLUMN     "pieceBalanceAfter" INTEGER,
ADD COLUMN     "pieceCount" INTEGER;

-- AlterTable
ALTER TABLE "purchase_items" ADD COLUMN     "pieceCount" INTEGER;

-- AlterTable
ALTER TABLE "sale_items" ADD COLUMN     "pieceCount" INTEGER;

-- AlterTable
ALTER TABLE "sale_return_items" ADD COLUMN     "pieceCount" INTEGER;

-- AlterTable
ALTER TABLE "purchase_return_items" ADD COLUMN     "pieceCount" INTEGER;

-- CreateTable
CREATE TABLE "aluminium_finishes" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sellingRate" DECIMAL(12,2) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "status" "ProductStatus" NOT NULL DEFAULT 'ACTIVE',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "aluminium_finishes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "aluminium_finishes_businessId_name_key" ON "aluminium_finishes"("businessId", "name");

-- CreateIndex
CREATE INDEX "products_finishId_idx" ON "products"("finishId");

-- CreateIndex
CREATE UNIQUE INDEX "products_businessId_finishId_section_key" ON "products"("businessId", "finishId", "section");

-- AddForeignKey
ALTER TABLE "aluminium_finishes" ADD CONSTRAINT "aluminium_finishes_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_finishId_fkey" FOREIGN KEY ("finishId") REFERENCES "aluminium_finishes"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

