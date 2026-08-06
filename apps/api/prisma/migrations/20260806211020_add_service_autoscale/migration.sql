-- AlterTable
ALTER TABLE "services" ADD COLUMN     "autoScaleCpuThreshold" DOUBLE PRECISION DEFAULT 70,
ADD COLUMN     "autoScaleEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "autoScaleMaxReplicas" INTEGER DEFAULT 3,
ADD COLUMN     "autoScaleMemoryThreshold" DOUBLE PRECISION DEFAULT 80,
ADD COLUMN     "autoScaleMinReplicas" INTEGER DEFAULT 1;
