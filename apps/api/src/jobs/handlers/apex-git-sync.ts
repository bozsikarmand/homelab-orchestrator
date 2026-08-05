import { Job } from 'bullmq';
import { JobLogger } from '../log.js';
import { exportToGit, importFromGit } from '../../services/apex/git.js';

export async function handleApexGitSync(job: Job): Promise<void> {
  const { jobId, serviceId, direction, workspace, appIds, branch, message } = job.data as {
    jobId: string;
    serviceId: string;
    direction: 'export' | 'import';
    workspace?: string;
    appIds?: number[];
    branch?: string;
    message?: string;
  };

  const logger = new JobLogger(jobId);

  await logger.info(`Starting APEX git ${direction} for service ${serviceId}...`);
  await logger.progress(10);

  try {
    if (direction === 'export') {
      await exportToGit(serviceId, { workspace, appIds, branch, message, direction: 'export' });
      await logger.info('APEX applications exported to git successfully.');
    } else {
      await importFromGit(serviceId, { workspace, appIds, branch, message, direction: 'import' });
      await logger.info('APEX applications imported from git successfully.');
    }
    await logger.progress(100);
  } catch (err: any) {
    await logger.error(`APEX git ${direction} failed: ${err.message}`);
    throw err;
  }
}
