import { Job } from 'bullmq';
import { JobLogger } from '../log.js';
import { updateComponent, type ApexComponent } from '../../services/apex/lifecycle.js';

export async function handleApexUpdate(job: Job): Promise<void> {
  const { jobId, serviceId, component, targetVersion, preBackup } = job.data as {
    jobId: string;
    serviceId: string;
    component: ApexComponent;
    targetVersion: string;
    preBackup?: boolean;
  };

  const logger = new JobLogger(jobId);

  await logger.info(`Updating APEX component ${component} to ${targetVersion}...`);
  await logger.progress(10);

  try {
    await updateComponent(serviceId, component, targetVersion, { preBackup });
    await logger.info(`Component ${component} updated successfully.`);
    await logger.progress(100);
  } catch (err: any) {
    await logger.error(`APEX update failed: ${err.message}`);
    throw err;
  }
}
