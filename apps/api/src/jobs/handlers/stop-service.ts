import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import { createProvider } from '../../providers/registry.js';
import { JobLogger } from '../log.js';

export async function handleStopService(job: Job): Promise<void> {
  const { jobId, serviceId } = job.data;
  const logger = new JobLogger(jobId);

  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    include: {
      server: { include: { provider: true } },
    },
  });

  if (!service) throw new Error('Service not found');

  await logger.info(`Stopping service: ${service.name}`);
  await logger.progress(10);

  if (!service.vmId) {
    throw new Error('Service has no associated VM');
  }

  const infra = createProvider(
    service.server.provider.type,
    service.server.provider.credentials as Record<string, unknown>,
  );

  await logger.info(`Stopping VM ${service.vmId}...`);
  await logger.progress(30);

  await infra.stopVM(String(service.vmId));
  infra.disconnect();

  await prisma.service.update({
    where: { id: serviceId },
    data: { status: 'STOPPED' },
  });

  await logger.info('Service stopped');
  await logger.progress(100);
}
