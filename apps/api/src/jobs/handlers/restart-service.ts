import { Job } from 'bullmq';
import { initServiceJob, createInfraProvider, updateServiceStatus } from './shared.js';

function extractVmIds(service: { vmId: number | null; outputs: unknown }): number[] {
  const vmIds = new Set<number>();
  if (service.vmId) vmIds.add(service.vmId);

  const outputs = service.outputs as Record<string, unknown> | null;
  if (outputs) {
    for (const [key, val] of Object.entries(outputs)) {
      if (key.includes('vm_id') && val != null) {
        const raw = typeof val === 'object' ? (val as Record<string, unknown>).value : val;
        const num = Number(raw);
        if (!isNaN(num) && num > 0) vmIds.add(num);
      }
    }
  }

  return [...vmIds];
}

export async function handleRestartService(job: Job): Promise<void> {
  const { serviceId, service, logger } = await initServiceJob(job);

  await logger.info(`Restarting service: ${service.name}`);
  await logger.progress(10);

  const infra = createInfraProvider(service);

  const vmIds = extractVmIds(service);
  if (vmIds.length === 0) {
    throw new Error('Service has no associated VM');
  }

  for (const vmId of vmIds) {
    await logger.info(`Rebooting VM ${vmId}...`);
    await infra.rebootVM(String(vmId));
  }

  await updateServiceStatus(serviceId, String(vmIds[0]), infra, 'RUNNING');

  await logger.info('Service restarted');
  await logger.progress(100);
}
