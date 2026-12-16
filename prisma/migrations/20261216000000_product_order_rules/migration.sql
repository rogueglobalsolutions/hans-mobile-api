-- Per-product order rules read from the product text: a most-per-order limit and "excluded from
-- all promotions" (discount codes take nothing off it).
ALTER TABLE "Product" ADD COLUMN "maxPerOrder" INTEGER;
ALTER TABLE "Product" ADD COLUMN "excludeFromDiscounts" BOOLEAN NOT NULL DEFAULT false;

-- MINT Signature Threads Kit: "Limit 2 kits per order. This product is excluded from all promotions."
UPDATE "Product" SET "maxPerOrder" = 2, "excludeFromDiscounts" = true WHERE "id" = 'mint_mint-signature-threads-kit';
