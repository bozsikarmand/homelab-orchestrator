import { jobRepository } from '../../repositories/job.js';
import { serverRepository } from '../../repositories/server.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { JobLogger } from '../log.js';

const execFileAsync = promisify(execFile);

const SSH_KEY_PATH =
  process.env.SSH_DEFAULT_KEY_PATH || process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
const SSH_USER = process.env.SSH_DEFAULT_USER || 'root';

export async function handleServerDiskCleanup(job: {
  data: { jobId: string; serverId: string };
}): Promise<void> {
  const { jobId, serverId } = job.data;
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  const server = await serverRepository.findUnique({ where: { id: serverId } });
  if (!server || !server.ipAddress) {
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: 'Server or IP not found' },
    });
    return;
  }

  const ip = server.ipAddress.includes('/') ? server.ipAddress.split('/')[0] : server.ipAddress;

  const commands = [
    'docker system prune -af --volumes || true',
    'journalctl --vacuum-time=7d || true',
    'find /tmp -type f -atime +7 -delete || true',
    'find /var/log -type f -name "*.log.*" -mtime +7 -delete || true',
  ];

  try {
    for (const cmd of commands) {
      await logger.info(`Running: ${cmd}`);
      const { stdout, stderr } = await execFileAsync(
        'ssh',
        [
          '-o',
          'StrictHostKeyChecking=accept-new',
          '-o',
          'UserKnownHostsFile=/dev/null',
          '-o',
          'ConnectTimeout=10',
          '-o',
          'BatchMode=yes',
          '-i',
          SSH_KEY_PATH,
          `${SSH_USER}@${ip}`,
          cmd,
        ],
        { timeout: 300000 }
      );
      if (stdout) await logger.info(stdout);
      if (stderr) await logger.warn(stderr);
    }

    await logger.info('Disk cleanup completed');
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
  } catch (err: any) {
    await logger.error(`Disk cleanup failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
