import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import { getServiceDefinition } from '../../services/catalog.js';
import { getDeployEngine } from '../../services/deploy-engine.js';
import { JobLogger } from '../log.js';

export async function handleDeployService(job: Job): Promise<void> {
  const { jobId, serviceId, catalogSlug } = job.data;
  const logger = new JobLogger(jobId);

  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    include: {
      server: { include: { provider: true } },
    },
  });

  if (!service) throw new Error('Service not found');

  const definition = await getServiceDefinition(catalogSlug);
  if (!definition) {
    throw new Error(`Service definition not found: ${catalogSlug}`);
  }

  await logger.info(`Deploying ${definition.name} on ${service.server.name}...`);

  const engine = getDeployEngine();
  await engine.deploy(service, definition, service.server.provider, logger);

  // Mark service as running after successful deploy
  await prisma.service.update({
    where: { id: serviceId },
    data: { status: 'RUNNING' },
  });
}
