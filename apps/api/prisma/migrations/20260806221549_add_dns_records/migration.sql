-- CreateTable
CREATE TABLE "dns_records" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "zone" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "ttl" INTEGER NOT NULL DEFAULT 300,
    "proxied" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dns_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "dns_records_orgId_idx" ON "dns_records"("orgId");

-- CreateIndex
CREATE INDEX "dns_records_zone_idx" ON "dns_records"("zone");

-- AddForeignKey
ALTER TABLE "dns_records" ADD CONSTRAINT "dns_records_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
