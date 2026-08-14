import { jobRepository } from '../../repositories/job.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { JobLogger } from '../log.js';

const execFileAsync = promisify(execFile);

export async function handleAcmeRenewal(job: {
  data: { jobId: string; orgId: string; email: string; domains: string[] };
}): Promise<void> {
  const { jobId, orgId, email, domains } = job.data;
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  if (domains.length === 0) {
    await logger.warn('No domains configured for ACME renewal');
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
    return;
  }

  try {
    const LE_DIR = `/etc/letsencrypt/${orgId}`;
    await execFileAsync('mkdir', ['-p', LE_DIR]);

    const certbot = process.env.CERTBOT_PATH || 'certbot';
    const args = [
      'certonly',
      '--non-interactive',
      '--agree-tos',
      '-m',
      email,
      '--dns-route53', // default DNS challenge; override via ACME_PLUGIN env
      '-d',
      domains.join(','),
      '--config-dir',
      `${LE_DIR}/config`,
      '--work-dir',
      `${LE_DIR}/work`,
      '--logs-dir',
      `${LE_DIR}/logs`,
      '--deploy-hook',
      `echo "renewed ${domains.join(',')}"`,
    ];

    const plugin = process.env.ACME_PLUGIN || 'dns-route53';
    if (plugin !== 'dns-route53') {
      // Replace challenge plugin in args
      args[args.indexOf('--dns-route53')] = `--${plugin}`;
    }

    await logger.info(`Running ${certbot} ${args.join(' ')}`);
    const { stdout, stderr } = await execFileAsync(certbot, args, { timeout: 600000 });
    await logger.info(stdout);
    if (stderr) await logger.warn(stderr);

    await logger.info('ACME renewal completed');
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
  } catch (err: any) {
    await logger.error(`ACME renewal failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
