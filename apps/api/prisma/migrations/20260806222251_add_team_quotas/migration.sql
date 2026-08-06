-- CreateTable
CREATE TABLE "team_quotas" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "maxCpuCores" INTEGER,
    "maxMemoryMB" INTEGER,
    "maxDiskGB" INTEGER,
    "maxServices" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "team_quotas_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "team_quotas_teamId_key" ON "team_quotas"("teamId");

-- AddForeignKey
ALTER TABLE "team_quotas" ADD CONSTRAINT "team_quotas_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;
