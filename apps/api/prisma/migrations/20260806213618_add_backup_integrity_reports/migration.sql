-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'BACKUP_INTEGRITY_REPORT';

-- DropIndex
DROP INDEX "backups_createdAt_idx";

-- CreateTable
CREATE TABLE "backup_integrity_reports" (
    "id" TEXT NOT NULL,
    "orgId" TEXT,
    "targetId" TEXT,
    "status" TEXT NOT NULL,
    "summary" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "backup_integrity_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "backup_integrity_reports_orgId_idx" ON "backup_integrity_reports"("orgId");

-- CreateIndex
CREATE INDEX "backup_integrity_reports_status_idx" ON "backup_integrity_reports"("status");

-- AddForeignKey
ALTER TABLE "backup_integrity_reports" ADD CONSTRAINT "backup_integrity_reports_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "backup_targets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
