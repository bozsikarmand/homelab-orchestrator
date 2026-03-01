import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import { getDeployEngine } from '../../services/deploy-engine.js';
import { JobLogger } from '../log.js';

export async function handleDestroyService(job: Job): Promise<void> {
  const { jobId, serviceId } = job.data;
  const logger = new JobLogger(jobId);

  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    include: {
      server: { include: { provider: true } },
    },
  });

  if (!service) throw new Error('Service not found');

  await logger.info(`Destroying service: ${service.name}`);

  const engine = getDeployEngine();
  await engine.destroy(service, service.server.provider, logger);
}
