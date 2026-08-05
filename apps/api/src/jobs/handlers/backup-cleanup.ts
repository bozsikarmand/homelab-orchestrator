import { Job } from 'bullmq';
import { JobLogger } from '../log.js';
import { BackupService } from '../../services/backup.js';
import { MonitorService } from '../../services/monitor.js';

export async function handleBackupCleanup(job: Job): Promise<void> {
  const { jobId } = job.data;
  const logger = new JobLogger(jobId);
  const service = new BackupService();

  await logger.info('Running backup cleanup...');
  await logger.progress(10);

  const cleaned = await service.cleanupExpired(logger);

  await logger.info(`Cleanup complete: ${cleaned} expired backup(s) removed`);

  // This daily job is the only scheduled housekeeping slot — prune old
  // health check results, aggregated service logs, and resolved alerts too.
  const pruned = await new MonitorService().cleanup();
  await logger.info(`Monitoring cleanup complete: ${pruned} old health check result(s) removed`);

  await logger.progress(100);
}
