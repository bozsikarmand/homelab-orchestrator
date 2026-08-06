-- CreateTable
CREATE TABLE "config_drift_reports" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "driftDetected" BOOLEAN NOT NULL DEFAULT false,
    "diffs" JSONB,
    "expectedHash" TEXT,
    "actualHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "config_drift_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "config_drift_reports_serviceId_idx" ON "config_drift_reports"("serviceId");

-- AddForeignKey
ALTER TABLE "config_drift_reports" ADD CONSTRAINT "config_drift_reports_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE CASCADE ON UPDATE CASCADE;
