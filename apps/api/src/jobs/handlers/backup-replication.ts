import { backupTargetRepository } from '../../repositories/backupTarget.js';
import { jobRepository } from '../../repositories/job.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { JobLogger } from '../log.js';

const execFileAsync = promisify(execFile);

export async function handleBackupReplication(job: {
  data: { jobId: string; sourceTargetId: string; destinationTargetId: string };
}): Promise<void> {
  const { jobId, sourceTargetId, destinationTargetId } = job.data;
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });
  await logger.info(`Starting replication from ${sourceTargetId} to ${destinationTargetId}`);

  try {
    const [source, destination] = await Promise.all([
      backupTargetRepository.findUnique({ where: { id: sourceTargetId } }),
      backupTargetRepository.findUnique({ where: { id: destinationTargetId } }),
    ]);

    if (!source || !destination) throw new Error('Source or destination target not found');

    const sourceConfig = source.config as Record<string, unknown>;
    const destConfig = destination.config as Record<string, unknown>;

    const sourceRepo =
      source.type === 'LOCAL'
        ? String(sourceConfig.path || '/data/backups/restic')
        : `s3:${sourceConfig.endpoint}/${sourceConfig.bucket}`;
    const destRepo =
      destination.type === 'LOCAL'
        ? String(destConfig.path || '/data/backups/restic-replica')
        : `s3:${destConfig.endpoint}/${destConfig.bucket}`;

    const resticPassword = process.env.RESTIC_PASSWORD;
    if (!resticPassword) {
      throw new Error(
        'RESTIC_PASSWORD environment variable is required. ' +
          'Provide it via Docker secret at /run/secrets/restic_password or via the SecretsBackend loader.'
      );
    }

    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      RESTIC_REPOSITORY: destRepo,
      RESTIC_REPOSITORY2: sourceRepo,
      RESTIC_PASSWORD: resticPassword,
    };

    if (destination.type === 'S3') {
      env.AWS_ACCESS_KEY_ID = String(destConfig.accessKeyId || '');
      env.AWS_SECRET_ACCESS_KEY = String(destConfig.secretAccessKey || '');
    }
    if (source.type === 'S3') {
      env.AWS_ACCESS_KEY_ID2 = String(sourceConfig.accessKeyId || '');
      env.AWS_SECRET_ACCESS_KEY2 = String(sourceConfig.secretAccessKey || '');
    }

    const { stdout } = await execFileAsync('restic', ['copy'], { env, timeout: 3600000 });
    await logger.info(stdout);
    await logger.info('Replication completed');

    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
  } catch (err: any) {
    await logger.error(`Replication failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
