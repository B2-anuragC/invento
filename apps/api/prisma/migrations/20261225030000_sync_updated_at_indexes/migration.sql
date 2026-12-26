-- Change-only sync downloads read records changed since the phone's last download.
CREATE INDEX "products_businessId_updatedAt_idx" ON "products"("businessId", "updatedAt");
CREATE INDEX "customers_businessId_updatedAt_idx" ON "customers"("businessId", "updatedAt");
CREATE INDEX "suppliers_businessId_updatedAt_idx" ON "suppliers"("businessId", "updatedAt");
CREATE INDEX "sales_businessId_updatedAt_idx" ON "sales"("businessId", "updatedAt");
CREATE INDEX "purchases_businessId_updatedAt_idx" ON "purchases"("businessId", "updatedAt");
