-- Abandoned-cart reminder emails: one per idle cart, and an opt-out per customer.
ALTER TABLE "Cart" ADD COLUMN "reminderSentAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "cartRemindersOff" BOOLEAN NOT NULL DEFAULT false;
