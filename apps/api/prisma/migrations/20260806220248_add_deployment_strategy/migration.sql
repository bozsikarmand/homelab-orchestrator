-- AlterTable
ALTER TABLE "services" ADD COLUMN     "activeColor" TEXT,
ADD COLUMN     "canaryWeight" INTEGER DEFAULT 0,
ADD COLUMN     "deploymentMode" TEXT NOT NULL DEFAULT 'standard';
