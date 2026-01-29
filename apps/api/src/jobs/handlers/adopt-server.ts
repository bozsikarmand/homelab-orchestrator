import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';

export async function handleAdoptServer(job: Job): Promise<void> {
  const { serverId } = job.data;

  const server = await prisma.server.findUnique({
    where: { id: serverId },
  });

  if (!server) {
    throw new Error('Server not found');
  }

  // TODO: Implement Proxmox connection test
  // 1. Test SSH connection
  // 2. Verify Proxmox API access
  // 3. Get server stats (CPU, memory, disk)

  // For now, just mark as connected
  await prisma.server.update({
    where: { id: serverId },
    data: {
      status: 'CONNECTED',
      // Mock stats
      cpuCores: 8,
      memoryMB: 32768,
      diskGB: 500,
      lastSyncAt: new Date(),
    },
  });
}
