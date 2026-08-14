import { serviceRepository } from '../../repositories/service.js';
import { Job } from 'bullmq';
import { getDeployEngine } from '../../services/deploy-engine.js';
import { JobLogger } from '../log.js';
import { getJobSignal } from '../signals.js';

export async function handleDestroyService(job: Job): Promise<void> {
  const { jobId, serviceId } = job.data;
  const logger = new JobLogger(jobId);

  const service = await serviceRepository.findUnique({
    where: { id: serviceId },
    include: {
      server: { include: { provider: true } },
    },
  });

  if (!service) throw new Error('Service not found');

  await logger.info(`Destroying service: ${service.name}`);

  if (service.catalogSlug === 'app') {
    // Git apps run as containers on a shared Docker Host — no terraform
    const { destroyApp } = await import('../../services/apps/deploy.js');
    await destroyApp(serviceId, logger);
    return;
  }

  const signal = getJobSignal(jobId);
  const engine = getDeployEngine();
  await engine.destroy(service, service.server.provider, logger, signal);
}
