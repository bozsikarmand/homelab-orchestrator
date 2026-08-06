-- CreateTable
CREATE TABLE "service_slos" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "targetAvailability" DOUBLE PRECISION NOT NULL DEFAULT 99.9,
    "targetLatencyMs" INTEGER DEFAULT 500,
    "lookbackDays" INTEGER NOT NULL DEFAULT 30,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_slos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_slos_serviceId_key" ON "service_slos"("serviceId");

-- AddForeignKey
ALTER TABLE "service_slos" ADD CONSTRAINT "service_slos_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE CASCADE ON UPDATE CASCADE;
