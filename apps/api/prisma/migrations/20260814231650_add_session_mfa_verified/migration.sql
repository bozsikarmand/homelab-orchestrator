-- DropForeignKey
ALTER TABLE "container_host_ports" DROP CONSTRAINT "container_host_ports_serviceId_fkey";

-- DropIndex
DROP INDEX "services_containerHostId_idx";

-- AlterTable
ALTER TABLE "mfa_methods" ADD COLUMN     "lastUsedAt" TIMESTAMP(3),
ADD COLUMN     "lastUsedCode" TEXT;

-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "mfaVerified" BOOLEAN NOT NULL DEFAULT false;
