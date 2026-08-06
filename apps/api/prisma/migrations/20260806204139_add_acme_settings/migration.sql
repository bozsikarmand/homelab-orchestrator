-- AlterEnum
ALTER TYPE "JobType" ADD VALUE 'ACME_RENEWAL';

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "acmeEmail" TEXT,
ADD COLUMN     "acmeEnabled" BOOLEAN NOT NULL DEFAULT false;
