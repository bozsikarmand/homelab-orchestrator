import { Job } from 'bullmq';
import { initServiceJob, createInfraProvider, updateServiceStatus } from './shared.js';

export async function handleStopService(job: Job): Promise<void> {
  const { serviceId, service, logger } = await initServiceJob(job);

  await logger.info(`Stopping service: ${service.name}`);
  await logger.progress(10);

  const infra = createInfraProvider(service);

  await logger.info(`Stopping VM ${service.vmId}...`);
  await logger.progress(30);

  await infra.stopVM(String(service.vmId));
  await updateServiceStatus(serviceId, String(service.vmId), infra, 'STOPPED');

  await logger.info('Service stopped');
  await logger.progress(100);
}
