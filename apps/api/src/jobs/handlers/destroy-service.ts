import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';

export async function handleDestroyService(job: Job): Promise<void> {
  const { serviceId } = job.data;

  const service = await prisma.service.findUnique({
    where: { id: serviceId },
  });

  if (!service) {
    throw new Error('Service not found');
  }

  // TODO: Implement Terraform destroy
  // 1. Run terraform destroy
  // 2. Cleanup any leftover resources

  // Delete the service record
  await prisma.service.delete({
    where: { id: serviceId },
  });
}
