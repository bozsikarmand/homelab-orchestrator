import type { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import type { ProviderType } from '../../generated/prisma/client.js';
import { createProvider } from '../../providers/registry.js';
import type { InfraProvider } from '../../providers/types.js';
import { JobLogger } from '../log.js';

type ServiceWithInfra = Awaited<ReturnType<typeof prisma.service.findUnique>> & {
  server: { provider: { type: string; credentials: unknown } };
};

/**
 * Common job setup: extract jobId/serviceId, create logger, fetch service with provider.
 */
export async function initServiceJob(job: Job) {
  const { jobId, serviceId } = job.data;
  const logger = new JobLogger(jobId);

  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    include: {
      server: { include: { provider: true } },
    },
  });

  if (!service) throw new Error('Service not found');

  return { serviceId, service: service as NonNullable<typeof service>, logger };
}

/**
 * Create infrastructure provider from a service's server.
 * Validates that the service has a VM ID.
 */
export function createInfraProvider(service: ServiceWithInfra): InfraProvider {
  if (!service.vmId) {
    throw new Error('Service has no associated VM');
  }
  return createProvider(
    service.server.provider.type as ProviderType,
    service.server.provider.credentials as Record<string, unknown>,
  );
}

/**
 * Get VM IP and update service status. Disconnects the provider.
 */
export async function updateServiceStatus(
  serviceId: string,
  vmId: string,
  infra: InfraProvider,
  status: 'RUNNING' | 'STOPPED',
): Promise<void> {
  const ip = status === 'RUNNING' ? await infra.getVMIP(vmId) : null;
  infra.disconnect();

  await prisma.service.update({
    where: { id: serviceId },
    data: {
      status,
      ...(ip && { ipAddress: ip }),
    },
  });
}
