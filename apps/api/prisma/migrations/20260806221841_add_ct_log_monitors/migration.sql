-- CreateTable
CREATE TABLE "ct_log_monitors" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "issuer" TEXT,
    "entries" JSONB,
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ct_log_monitors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ct_log_monitors_orgId_idx" ON "ct_log_monitors"("orgId");

-- CreateIndex
CREATE INDEX "ct_log_monitors_domain_idx" ON "ct_log_monitors"("domain");

-- AddForeignKey
ALTER TABLE "ct_log_monitors" ADD CONSTRAINT "ct_log_monitors_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
