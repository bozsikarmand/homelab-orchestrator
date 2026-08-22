import { jobRepository } from '../../repositories/job.js';
import { spawn } from 'child_process';
import { JobLogger } from '../log.js';

const RESTIC_REPO = process.env.RESTIC_REPOSITORY || '/data/backups/restic';

function getResticPassword(): string {
  const password = process.env.RESTIC_PASSWORD;
  if (!password) {
    throw new Error(
      'RESTIC_PASSWORD environment variable is required. ' +
        'Provide it via Docker secret at /run/secrets/restic_password or via the SecretsBackend loader.'
    );
  }
  return password;
}

export async function handleBackupKeyRotation(job: {
  data: { jobId: string; newPassword: string };
}): Promise<void> {
  const { jobId, newPassword } = job.data;
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });
  await logger.info('Starting backup encryption key rotation');

  try {
    const resticPassword = getResticPassword();

    const child = spawn('restic', ['key', 'passwd'], {
      env: { ...process.env, RESTIC_REPOSITORY: RESTIC_REPO, RESTIC_PASSWORD: resticPassword },
      timeout: 300000,
    });

    let output = '';
    let errorOutput = '';

    child.stdout.on('data', (data) => {
      output += data.toString();
    });
    child.stderr.on('data', (data) => {
      errorOutput += data.toString();
    });

    await new Promise<void>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`restic key passwd exited with ${code}: ${errorOutput || output}`));
      });

      // restic key passwd prompts: enter password for new key, then again
      child.stdin.write(`${newPassword}\n${newPassword}\n`);
      child.stdin.end();
    });

    await logger.info('Backup encryption password rotated successfully');

    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
  } catch (err: any) {
    await logger.error(`Backup key rotation failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
