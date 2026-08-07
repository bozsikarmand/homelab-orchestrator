-- CreateTable
CREATE TABLE "container_hosts" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ipAddress" TEXT NOT NULL,
    "portRangeStart" INTEGER NOT NULL DEFAULT 20000,
    "portRangeEnd" INTEGER NOT NULL DEFAULT 29999,
    "nextPort" INTEGER NOT NULL DEFAULT 20000,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "container_hosts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "container_host_ports" (
    "id" TEXT NOT NULL,
    "containerHostId" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "serviceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "container_host_ports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "container_hosts_serverId_key" ON "container_hosts"("serverId");

-- CreateIndex
CREATE INDEX "container_hosts_orgId_idx" ON "container_hosts"("orgId");

-- CreateIndex
CREATE INDEX "container_hosts_status_idx" ON "container_hosts"("status");

-- CreateIndex
CREATE UNIQUE INDEX "container_host_ports_containerHostId_port_key" ON "container_host_ports"("containerHostId", "port");

-- CreateIndex
CREATE INDEX "container_host_ports_containerHostId_idx" ON "container_host_ports"("containerHostId");

-- CreateIndex
CREATE INDEX "container_host_ports_serviceId_idx" ON "container_host_ports"("serviceId");

-- AddForeignKey
ALTER TABLE "container_hosts" ADD CONSTRAINT "container_hosts_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "container_hosts" ADD CONSTRAINT "container_hosts_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "container_host_ports" ADD CONSTRAINT "container_host_ports_containerHostId_fkey" FOREIGN KEY ("containerHostId") REFERENCES "container_hosts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "container_host_ports" ADD CONSTRAINT "container_host_ports_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "services" ADD COLUMN "provisioningMode" TEXT NOT NULL DEFAULT 'vm',
ADD COLUMN "containerHostId" TEXT,
ADD COLUMN "hostPort" INTEGER;

-- CreateIndex
CREATE INDEX "services_containerHostId_idx" ON "services"("containerHostId");

-- AddForeignKey
ALTER TABLE "services" ADD CONSTRAINT "services_containerHostId_fkey" FOREIGN KEY ("containerHostId") REFERENCES "container_hosts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
