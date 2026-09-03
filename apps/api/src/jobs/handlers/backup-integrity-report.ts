import { backupIntegrityReportRepository } from '../../repositories/backupIntegrityReport.js';
import { backupTargetRepository } from '../../repositories/backupTarget.js';
import { jobRepository } from '../../repositories/job.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { JobLogger } from '../log.js';

const execFileAsync = promisify(execFile);

export async function handleBackupIntegrityReport(job: {
  data: { jobId: string; reportId: string; targetId: string };
}): Promise<void> {
  const { jobId, reportId, targetId } = job.data;
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });
  await backupIntegrityReportRepository.update({
    where: { id: reportId },
    data: { status: 'RUNNING' },
  });

  const target = await backupTargetRepository.findUnique({ where: { id: targetId } });
  if (!target) {
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: 'Target not found' },
    });
    await backupIntegrityReportRepository.update({
      where: { id: reportId },
      data: { status: 'FAILED', completedAt: new Date(), error: 'Target not found' },
    });
    return;
  }

  const targetConfig = target.config as Record<string, unknown>;
  const repo =
    target.type === 'LOCAL'
      ? String(targetConfig.path || '/data/backups/restic')
      : `s3:${targetConfig.endpoint}/${targetConfig.bucket}`;

    const resticPassword = process.env.RESTIC_PASSWORD;
    if (!resticPassword) {
      throw new Error(
        'RESTIC_PASSWORD environment variable is required. ' +
          'Provide it via Docker secret at /run/secrets/restic_password or via the SecretsBackend loader.'
      );
    }

  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    RESTIC_REPOSITORY: repo,
    RESTIC_PASSWORD: resticPassword,
  };
  if (target.type === 'S3') {
    env.AWS_ACCESS_KEY_ID = String(targetConfig.accessKeyId || '');
    env.AWS_SECRET_ACCESS_KEY = String(targetConfig.secretAccessKey || '');
  }

  try {
    await logger.info(`Starting restic check on ${repo}`);
    const start = Date.now();
    const { stdout, stderr } = await execFileAsync('restic', ['check', '--read-data-subset=10%'], {
      env,
      timeout: 3600000,
    });
    const durationMs = Date.now() - start;
    await logger.info(stdout);
    if (stderr) await logger.warn(stderr);

    const errors = (stdout.match(/error:/gi) || []).length;
    const summary = { checkedSnapshots: 0, errors, durationMs };

    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
    await backupIntegrityReportRepository.update({
      where: { id: reportId },
      data: { status: errors > 0 ? 'FAILED' : 'COMPLETED', completedAt: new Date(), summary },
    });
  } catch (err: any) {
    await logger.error(`Integrity report failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
    await backupIntegrityReportRepository.update({
      where: { id: reportId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
