import { Job } from 'bullmq';
import { initServiceJob, createInfraProvider, updateServiceStatus } from './shared.js';

export async function handleRestartService(job: Job): Promise<void> {
  const { serviceId, service, logger } = await initServiceJob(job);

  await logger.info(`Restarting service: ${service.name}`);
  await logger.progress(10);

  const infra = createInfraProvider(service);

  await logger.info(`Rebooting VM ${service.vmId}...`);
  await logger.progress(30);

  await infra.rebootVM(String(service.vmId));
  await logger.progress(80);

  await updateServiceStatus(serviceId, String(service.vmId), infra, 'RUNNING');

  await logger.info('Service restarted');
  await logger.progress(100);
}
