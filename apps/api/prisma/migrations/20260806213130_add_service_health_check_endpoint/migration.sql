-- AlterTable
ALTER TABLE "services" ADD COLUMN     "healthCheckPath" TEXT,
ADD COLUMN     "healthCheckPort" INTEGER;
