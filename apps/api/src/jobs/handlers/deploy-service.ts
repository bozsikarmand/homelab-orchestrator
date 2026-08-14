import { serviceRepository } from '../../repositories/service.js';
import { Job } from 'bullmq';
import { getServiceDefinition } from '../../services/catalog.js';
import { getDeployEngine } from '../../services/deploy-engine.js';
import { JobLogger } from '../log.js';
import { getJobSignal } from '../signals.js';

export async function handleDeployService(job: Job): Promise<void> {
  const { jobId, serviceId, catalogSlug: dataCatalogSlug } = job.data;
  const logger = new JobLogger(jobId);

  const service = await serviceRepository.findUnique({
    where: { id: serviceId },
    include: {
      server: { include: { provider: true } },
    },
  });

  if (!service) throw new Error('Service not found');

  const catalogSlug = dataCatalogSlug ?? service.catalogSlug;
  if (!catalogSlug) {
    throw new Error(`Missing catalogSlug for service ${serviceId}`);
  }

  // Check dependencies
  if (service.dependsOn.length > 0) {
    const deps = await serviceRepository.findMany({
      where: { id: { in: service.dependsOn } },
      select: { id: true, name: true, status: true },
    });
    const missing = deps.filter((d) => d.status !== 'RUNNING');
    if (missing.length > 0) {
      throw new Error(
        `Cannot deploy: dependencies not running: ${missing.map((d) => `${d.name} (${d.status})`).join(', ')}`,
      );
    }
  }

  const definition = await getServiceDefinition(catalogSlug);
  if (!definition) {
    throw new Error(`Service definition not found: ${catalogSlug}`);
  }

  await logger.info(`Deploying ${definition.name} on ${service.server.name}...`);

  const signal = getJobSignal(jobId);

  if (catalogSlug === 'app') {
    // Git apps deploy as containers on a shared Docker Host — no terraform
    const { deployApp } = await import('../../services/apps/deploy.js');
    await deployApp(serviceId, logger);
  } else {
    const engine = getDeployEngine();
    await engine.deploy(service, definition, service.server.provider, logger, signal);
  }

  // Mark service as running after successful deploy
  await serviceRepository.update({
    where: { id: serviceId },
    data: { status: 'RUNNING' },
  });
}
