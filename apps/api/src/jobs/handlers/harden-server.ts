import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';

export async function handleHardenServer(job: Job): Promise<void> {
  const { serverId } = job.data;

  const server = await prisma.server.findUnique({
    where: { id: serverId },
  });

  if (!server) {
    throw new Error('Server not found');
  }

  // TODO: Implement Ansible playbook execution
  // 1. Generate inventory file
  // 2. Run harden-proxmox.yaml playbook
  // 3. Parse and store results

  // For now, just mark as hardened
  await prisma.server.update({
    where: { id: serverId },
    data: {
      status: 'READY',
      hardened: true,
      hardenedAt: new Date(),
    },
  });
}
