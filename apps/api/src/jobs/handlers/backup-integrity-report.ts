import { execFile } from 'child_process';
import { promisify } from 'util';
import { prisma } from '../../lib/prisma.js';
import { JobLogger } from '../log.js';

const execFileAsync = promisify(execFile);

export async function handleBackupIntegrityReport(job: { data: { jobId: string; reportId: string; targetId: string } }): Promise<void> {
  const { jobId, reportId, targetId } = job.data;
  const logger = new JobLogger(jobId);

  await prisma.job.update({ where: { id: jobId }, data: { status: 'RUNNING', startedAt: new Date() } });
  await prisma.backupIntegrityReport.update({ where: { id: reportId }, data: { status: 'RUNNING' } });

  const target = await prisma.backupTarget.findUnique({ where: { id: targetId } });
  if (!target) {
    await prisma.job.update({ where: { id: jobId }, data: { status: 'FAILED', completedAt: new Date(), error: 'Target not found' } });
    await prisma.backupIntegrityReport.update({ where: { id: reportId }, data: { status: 'FAILED', completedAt: new Date(), error: 'Target not found' } });
    return;
  }

  const targetConfig = target.config as Record<string, unknown>;
  const repo = target.type === 'LOCAL'
    ? String(targetConfig.path || '/data/backups/restic')
    : `s3:${targetConfig.endpoint}/${targetConfig.bucket}`;

  const env: Record<string, string> = {
    ...process.env as Record<string, string>,
    RESTIC_REPOSITORY: repo,
    RESTIC_PASSWORD: process.env.RESTIC_PASSWORD || process.env.CONFIG_ENCRYPTION_KEY || '',
  };
  if (target.type === 'S3') {
    env.AWS_ACCESS_KEY_ID = String(targetConfig.accessKeyId || '');
    env.AWS_SECRET_ACCESS_KEY = String(targetConfig.secretAccessKey || '');
  }

  try {
    await logger.info(`Starting restic check on ${repo}`);
    const start = Date.now();
    const { stdout, stderr } = await execFileAsync('restic', ['check', '--read-data-subset=10%'], { env, timeout: 3600000 });
    const durationMs = Date.now() - start;
    await logger.info(stdout);
    if (stderr) await logger.warn(stderr);

    const errors = (stdout.match(/error:/gi) || []).length;
    const summary = { checkedSnapshots: 0, errors, durationMs };

    await prisma.job.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
    await prisma.backupIntegrityReport.update({
      where: { id: reportId },
      data: { status: errors > 0 ? 'FAILED' : 'COMPLETED', completedAt: new Date(), summary },
    });
  } catch (err: any) {
    await logger.error(`Integrity report failed: ${err.message}`);
    await prisma.job.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
    await prisma.backupIntegrityReport.update({
      where: { id: reportId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
