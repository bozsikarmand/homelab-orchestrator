import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';

export async function handleStartService(job: Job): Promise<void> {
  const { serviceId } = job.data;

  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    include: { server: true },
  });

  if (!service) {
    throw new Error('Service not found');
  }

  // TODO: Implement Proxmox VM start
  // 1. Call Proxmox API to start VM
  // 2. Wait for VM to be running
  // 3. Run health check

  await prisma.service.update({
    where: { id: serviceId },
    data: { status: 'RUNNING' },
  });
}
