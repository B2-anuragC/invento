-- Stock activity and the dashboard's recent transactions list a shop's movements newest first.
CREATE INDEX "inventory_transactions_businessId_createdAt_idx" ON "inventory_transactions"("businessId", "createdAt");
