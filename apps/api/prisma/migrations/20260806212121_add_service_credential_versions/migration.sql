-- CreateTable
CREATE TABLE "service_credential_versions" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_credential_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "service_credential_versions_serviceId_createdAt_idx" ON "service_credential_versions"("serviceId", "createdAt");

-- AddForeignKey
ALTER TABLE "service_credential_versions" ADD CONSTRAINT "service_credential_versions_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE CASCADE ON UPDATE CASCADE;
