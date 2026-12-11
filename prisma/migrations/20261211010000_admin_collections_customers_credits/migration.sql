-- Admin tools: stored collections, customer suspension, and manual credit adjustments.

-- AlterEnum: manual credit adjustments get their own types so training totals stay honest.
ALTER TYPE "CreditTransactionType" ADD VALUE 'ADMIN_ADDED';
ALTER TYPE "CreditTransactionType" ADD VALUE 'ADMIN_REMOVED';

-- AlterTable: remember the status to return to when a suspension is lifted.
ALTER TABLE "User" ADD COLUMN "suspendedFromStatus" "AccountStatus";

-- CreateTable
CREATE TABLE "Collection" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "ruleVendor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Collection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CollectionProduct" (
    "collectionId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CollectionProduct_pkey" PRIMARY KEY ("collectionId","productId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Collection_slug_key" ON "Collection"("slug");

-- CreateIndex
CREATE INDEX "CollectionProduct_productId_idx" ON "CollectionProduct"("productId");

-- AddForeignKey
ALTER TABLE "CollectionProduct" ADD CONSTRAINT "CollectionProduct_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "Collection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectionProduct" ADD CONSTRAINT "CollectionProduct_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep today's collections: one automatic "Vendor is X" collection per vendor in use.
INSERT INTO "Collection" ("id", "title", "slug", "ruleVendor", "updatedAt")
SELECT md5(random()::text || clock_timestamp()::text || v."vendor"),
       v."vendor",
       trim(both '-' from lower(regexp_replace(v."vendor", '[^a-zA-Z0-9]+', '-', 'g'))) || '-' || substr(md5(v."vendor"), 1, 6),
       v."vendor",
       CURRENT_TIMESTAMP
FROM (SELECT DISTINCT "vendor" FROM "Product" WHERE "vendor" IS NOT NULL AND trim("vendor") <> '') v;
