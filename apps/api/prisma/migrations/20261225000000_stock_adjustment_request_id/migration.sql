-- A stock adjustment sent again (a retry after a lost response) is applied once.
ALTER TABLE "inventory_transactions" ADD COLUMN "requestId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "inventory_transactions_businessId_requestId_key" ON "inventory_transactions"("businessId", "requestId");
