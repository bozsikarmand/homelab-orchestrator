-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'VM_SNAPSHOT';

-- CreateTable
CREATE TABLE "vm_snapshot_schedules" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "vmId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "cronExpression" TEXT NOT NULL,
    "retentionCount" INTEGER NOT NULL DEFAULT 3,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vm_snapshot_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vm_snapshot_schedules_serverId_idx" ON "vm_snapshot_schedules"("serverId");

-- AddForeignKey
ALTER TABLE "vm_snapshot_schedules" ADD CONSTRAINT "vm_snapshot_schedules_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
