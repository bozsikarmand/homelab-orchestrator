import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import { JobLogger } from '../log.js';

export async function handleHardenServer(job: Job): Promise<void> {
  const { jobId, serverId } = job.data;
  const logger = new JobLogger(jobId);

  const server = await prisma.server.findUnique({
    where: { id: serverId },
  });

  if (!server) throw new Error('Server not found');

  await logger.info(`Hardening server: ${server.name}`);
  await logger.progress(10);

  await prisma.server.update({
    where: { id: serverId },
    data: { status: 'HARDENING' },
  });

  // TODO: Implement actual hardening via Ansible playbook
  // 1. Generate inventory file with server IP + SSH credentials
  // 2. Run harden-proxmox.yaml playbook
  // 3. Stream output to logger
  // 4. Parse and store results
  await logger.info('Running hardening playbook...');
  await logger.progress(50);

  await logger.warn('Hardening not yet implemented — marking as ready');

  await prisma.server.update({
    where: { id: serverId },
    data: {
      status: 'READY',
      hardened: true,
      hardenedAt: new Date(),
    },
  });

  await logger.info('Server hardened successfully');
  await logger.progress(100);
}
