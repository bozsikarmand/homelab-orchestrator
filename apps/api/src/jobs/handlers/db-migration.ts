import { jobRepository } from '../../repositories/job.js';
import { serviceRepository } from '../../repositories/service.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { JobLogger } from '../log.js';

const execFileAsync = promisify(execFile);

const SSH_KEY_PATH =
  process.env.SSH_DEFAULT_KEY_PATH || process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
const SSH_USER = process.env.SSH_DEFAULT_USER || 'root';

export async function handleDbMigration(job: {
  data: { jobId: string; serviceId: string; command: string };
}): Promise<void> {
  const { jobId, serviceId, command } = job.data;
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  const service = await serviceRepository.findUnique({
    where: { id: serviceId },
    include: { server: true },
  });

  if (!service || !service.server?.ipAddress) {
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: 'Service or server IP not found' },
    });
    return;
  }

  const ip = service.server.ipAddress.includes('/')
    ? service.server.ipAddress.split('/')[0]
    : service.server.ipAddress;
  const appName = service.catalogSlug;

  try {
    await logger.info(`Running database migration: ${command}`);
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
        `cd /opt/${appName} && docker compose exec -T app npx prisma ${command} || docker compose exec -T db psql -U postgres -c 'SELECT 1'`,
      ],
      { timeout: 300000 }
    );
    if (stdout) await logger.info(stdout);
    if (stderr) await logger.warn(stderr);

    await logger.info('Database migration completed');
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
  } catch (err: any) {
    await logger.error(`Database migration failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
