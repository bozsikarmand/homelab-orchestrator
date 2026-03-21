import { Job } from 'bullmq';
import { initServiceJob, createInfraProvider, updateServiceStatus } from './shared.js';

export async function handleStartService(job: Job): Promise<void> {
  const { serviceId, service, logger } = await initServiceJob(job);

  await logger.info(`Starting service: ${service.name}`);
  await logger.progress(10);

  const infra = createInfraProvider(service);

  await logger.info(`Starting VM ${service.vmId}...`);
  await logger.progress(30);

  await infra.startVM(String(service.vmId));
  await logger.progress(80);

  await updateServiceStatus(serviceId, String(service.vmId), infra, 'RUNNING');

  await logger.info('Service started');
  await logger.progress(100);
}
