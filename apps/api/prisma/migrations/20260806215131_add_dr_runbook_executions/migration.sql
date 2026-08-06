-- CreateTable
CREATE TABLE "dr_runbook_executions" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "summary" TEXT,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "triggeredById" TEXT,

    CONSTRAINT "dr_runbook_executions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "dr_runbook_executions_orgId_startedAt_idx" ON "dr_runbook_executions"("orgId", "startedAt");

-- AddForeignKey
ALTER TABLE "dr_runbook_executions" ADD CONSTRAINT "dr_runbook_executions_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
