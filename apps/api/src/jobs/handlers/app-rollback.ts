import { Job } from 'bullmq';
import { JobLogger } from '../log.js';

export async function handleAppRollback(job: Job): Promise<void> {
  const { jobId, serviceId } = job.data;
  const logger = new JobLogger(jobId);

  const { rollbackApp } = await import('../../services/apps/deploy.js');
  await rollbackApp(serviceId, logger);
}
