import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';

export async function handleStopService(job: Job): Promise<void> {
  const { serviceId } = job.data;

  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    include: { server: true },
  });

  if (!service) {
    throw new Error('Service not found');
  }

  // TODO: Implement Proxmox VM stop
  // 1. Call Proxmox API to stop VM
  // 2. Wait for VM to be stopped

  await prisma.service.update({
    where: { id: serviceId },
    data: { status: 'STOPPED' },
  });
}
