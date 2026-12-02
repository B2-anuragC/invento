-- CreateTable
CREATE TABLE "activity_logs" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "viaSupport" BOOLEAN NOT NULL DEFAULT false,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "activity_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "activity_logs_businessId_createdAt_id_idx" ON "activity_logs"("businessId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "activity_logs_businessId_entityType_createdAt_idx" ON "activity_logs"("businessId", "entityType", "createdAt");

-- CreateIndex
CREATE INDEX "activity_logs_businessId_actorId_createdAt_idx" ON "activity_logs"("businessId", "actorId", "createdAt");

-- AddForeignKey
ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Audit clean-up (agreed with the product owner, docs/features/activity-log D2):
-- reads are no longer audited, so remove the read rows written before.
-- Support rows for changes (POST, PATCH, PUT, DELETE) are kept: queued uploads
-- verify their authorization against them by id.
DELETE FROM "platform_audit_logs"
WHERE "action" = 'PLATFORM_DATA_READ'
   OR ("action" = 'BUSINESS_SUPPORT_ACCESS' AND "next"->>'method' IN ('GET', 'HEAD'));
