-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "estimatedDeliveryAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ShipmentEvent" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "milestone" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "location" TEXT,
    "code" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShipmentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShipmentEvent_orderId_occurredAt_idx" ON "ShipmentEvent"("orderId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentEvent_orderId_trackingNumber_occurredAt_description_key" ON "ShipmentEvent"("orderId", "trackingNumber", "occurredAt", "description");

-- AddForeignKey
ALTER TABLE "ShipmentEvent" ADD CONSTRAINT "ShipmentEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
