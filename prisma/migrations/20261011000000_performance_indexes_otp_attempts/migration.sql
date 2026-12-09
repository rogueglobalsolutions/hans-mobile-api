-- AlterTable
ALTER TABLE "Otp" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_role_accountStatus_idx" ON "User"("role", "accountStatus");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_accountStatus_hasSubmittedVerification_idx" ON "User"("accountStatus", "hasSubmittedVerification");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_profilePicturePath_idx" ON "User"("profilePicturePath");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_idDocumentFrontPath_idx" ON "User"("idDocumentFrontPath");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_idDocumentBackPath_idx" ON "User"("idDocumentBackPath");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Otp_userId_used_idx" ON "Otp"("userId", "used");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Enrollment_trainingId_status_idx" ON "Enrollment"("trainingId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Enrollment_salesRepId_idx" ON "Enrollment"("salesRepId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CreditTransaction_userId_createdAt_idx" ON "CreditTransaction"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrainingChangeRequest_supportingDocumentPath_idx" ON "TrainingChangeRequest"("supportingDocumentPath");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Order_paidAt_idx" ON "Order"("paidAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Order_userId_createdAt_idx" ON "Order"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Order_paymentStatus_createdAt_idx" ON "Order"("paymentStatus", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ShippingLabel_labelUrl_idx" ON "ShippingLabel"("labelUrl");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Appointment_medUserId_idx" ON "Appointment"("medUserId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Appointment_salesRepId_idx" ON "Appointment"("salesRepId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Appointment_status_date_idx" ON "Appointment"("status", "date");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ChatMessage_createdAt_idx" ON "ChatMessage"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ChatMessage_userId_idx" ON "ChatMessage"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ChatMessage_imageUrl_idx" ON "ChatMessage"("imageUrl");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrainingFolder_trainingId_idx" ON "TrainingFolder"("trainingId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrainingFolder_parentId_idx" ON "TrainingFolder"("parentId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrainingDocument_folderId_idx" ON "TrainingDocument"("folderId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrainingDocument_filePath_idx" ON "TrainingDocument"("filePath");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BeforeAndAfterEntry_userId_createdAt_idx" ON "BeforeAndAfterEntry"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BeforeAndAfterMedia_entryId_idx" ON "BeforeAndAfterMedia"("entryId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BeforeAndAfterMedia_filePath_idx" ON "BeforeAndAfterMedia"("filePath");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ContestEntry_createdAt_idx" ON "ContestEntry"("createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ContestEntry_userId_createdAt_idx" ON "ContestEntry"("userId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ContestEntryMedia_entryId_idx" ON "ContestEntryMedia"("entryId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ContestEntryMedia_filePath_idx" ON "ContestEntryMedia"("filePath");

