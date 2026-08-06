-- AlterTable
ALTER TABLE "backup_targets" ADD COLUMN     "replicationTargetId" TEXT;

-- AddForeignKey
ALTER TABLE "backup_targets" ADD CONSTRAINT "backup_targets_replicationTargetId_fkey" FOREIGN KEY ("replicationTargetId") REFERENCES "backup_targets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
