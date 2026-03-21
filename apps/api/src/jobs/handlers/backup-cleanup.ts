import { Job } from 'bullmq';
import { JobLogger } from '../log.js';
import { BackupService } from '../../services/backup.js';

export async function handleBackupCleanup(job: Job): Promise<void> {
  const { jobId } = job.data;
  const logger = new JobLogger(jobId);
  const service = new BackupService();

  await logger.info('Running backup cleanup...');
  await logger.progress(10);

  const cleaned = await service.cleanupExpired(logger);

  await logger.info(`Cleanup complete: ${cleaned} expired backup(s) removed`);
  await logger.progress(100);
}
