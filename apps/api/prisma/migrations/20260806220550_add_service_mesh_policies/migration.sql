-- CreateTable
CREATE TABLE "service_mesh_policies" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "mtlsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "ingressEnabled" BOOLEAN NOT NULL DEFAULT true,
    "allowedServices" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_mesh_policies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "service_mesh_policies_orgId_idx" ON "service_mesh_policies"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "service_mesh_policies_serviceId_key" ON "service_mesh_policies"("serviceId");

-- AddForeignKey
ALTER TABLE "service_mesh_policies" ADD CONSTRAINT "service_mesh_policies_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_mesh_policies" ADD CONSTRAINT "service_mesh_policies_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE CASCADE ON UPDATE CASCADE;
