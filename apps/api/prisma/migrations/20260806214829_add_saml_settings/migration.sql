-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "enforceSso" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "samlEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "samlEntityId" TEXT,
ADD COLUMN     "samlMetadataUrl" TEXT;
