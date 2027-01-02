-- Aluminium bought in bundles: each bundle's weight and the sections inside it, as on the supplier's bill.
ALTER TABLE "purchase_items" ADD COLUMN "bundles" JSONB;
