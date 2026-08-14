import { Job } from 'bullmq';
import { JobLogger } from '../log.js';
import { createWorkspace, deleteWorkspace } from '../../services/apex/lifecycle.js';

export async function handleApexWorkspace(job: Job): Promise<void> {
  const { jobId, serviceId, action, workspaceName, devUsername, devPassword, devEmail } =
    job.data as {
      jobId: string;
      serviceId: string;
      action: 'create' | 'delete';
      workspaceName: string;
      devUsername?: string;
      devPassword?: string;
      devEmail?: string;
    };

  const logger = new JobLogger(jobId);

  await logger.info(`APEX workspace ${action}: ${workspaceName}...`);
  await logger.progress(10);

  try {
    if (action === 'create') {
      await createWorkspace(serviceId, workspaceName, { devUsername, devPassword, devEmail });
    } else {
      await deleteWorkspace(serviceId, workspaceName);
    }
    await logger.info(`Workspace ${action} completed successfully.`);
    await logger.progress(100);
  } catch (err: any) {
    await logger.error(`APEX workspace ${action} failed: ${err.message}`);
    throw err;
  }
}
