-- AlterTable
ALTER TABLE "backup_targets" ADD COLUMN     "orgId" TEXT;

-- CreateIndex
CREATE INDEX "backup_targets_orgId_idx" ON "backup_targets"("orgId");

-- AddForeignKey
ALTER TABLE "backup_targets" ADD CONSTRAINT "backup_targets_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
