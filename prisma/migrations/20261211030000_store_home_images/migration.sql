-- CreateTable
CREATE TABLE "StoreHomeImage" (
    "slot" TEXT NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreHomeImage_pkey" PRIMARY KEY ("slot")
);