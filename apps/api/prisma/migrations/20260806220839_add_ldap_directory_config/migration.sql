-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'LDAP_SYNC';

-- CreateTable
CREATE TABLE "ldap_directory_configs" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "bindDn" TEXT NOT NULL,
    "bindPassword" TEXT NOT NULL,
    "baseDn" TEXT NOT NULL,
    "groupFilter" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ldap_directory_configs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ldap_directory_configs_orgId_key" ON "ldap_directory_configs"("orgId");

-- AddForeignKey
ALTER TABLE "ldap_directory_configs" ADD CONSTRAINT "ldap_directory_configs_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
