import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import { getServiceDefinition } from '../../services/catalog.js';

export async function handleDeployService(job: Job): Promise<void> {
  const { serviceId, catalogSlug, config } = job.data;

  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    include: { server: true },
  });

  if (!service) {
    throw new Error('Service not found');
  }

  const definition = await getServiceDefinition(catalogSlug);
  if (!definition) {
    throw new Error(`Service definition not found: ${catalogSlug}`);
  }

  // TODO: Implement Terraform deployment
  // 1. Generate terraform.tfvars from config
  // 2. Run terraform init
  // 3. Run terraform apply
  // 4. Parse outputs

  // For now, mock deployment
  const mockVmId = 100 + Math.floor(Math.random() * 100);
  const mockIp = `192.168.100.${mockVmId}`;

  await prisma.service.update({
    where: { id: serviceId },
    data: {
      status: 'RUNNING',
      vmId: mockVmId,
      ipAddress: mockIp,
      outputs: {
        vm_ip: mockIp,
        api_addr: `http://${mockIp}:8200`,
      },
    },
  });
}
