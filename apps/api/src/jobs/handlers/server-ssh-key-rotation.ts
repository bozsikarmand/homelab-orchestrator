import { jobRepository } from '../../repositories/job.js';
import { serverRepository } from '../../repositories/server.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { JobLogger } from '../log.js';

const execFileAsync = promisify(execFile);

const SSH_KEY_PATH =
  process.env.SSH_DEFAULT_KEY_PATH || process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
const SSH_USER = process.env.SSH_DEFAULT_USER || 'root';

export async function handleServerSshKeyRotation(job: {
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
  const keyDir = `/tmp/homelab-ssh-keys/${serverId}`;
  const newKey = `${keyDir}/id_rsa`;

  try {
    await execFileAsync('mkdir', ['-p', keyDir]);
    await logger.info('Generating new 4096-bit RSA key pair');
    await execFileAsync(
      'ssh-keygen',
      ['-t', 'rsa', '-b', '4096', '-f', newKey, '-N', '', '-C', `homelab-${serverId}`],
      { timeout: 60000 }
    );

    await logger.info('Uploading new public key to server');
    const pubKeyPath = `${newKey}.pub`;
    const remoteTmp = `/tmp/homelab-key-${serverId}.pub`;
    await execFileAsync(
      'scp',
      [
        '-o',
        'StrictHostKeyChecking=accept-new',
        '-o',
        'UserKnownHostsFile=/dev/null',
        '-o',
        'ConnectTimeout=10',
        '-i',
        SSH_KEY_PATH,
        pubKeyPath,
        `${SSH_USER}@${ip}:${remoteTmp}`,
      ],
      { timeout: 300000 }
    );
    await execFileAsync(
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
        `mkdir -p ~/.ssh && cat ${remoteTmp} >> ~/.ssh/authorized_keys && rm ${remoteTmp}`,
      ],
      { timeout: 300000 }
    );

    await logger.warn(
      'Operator must remove the old public key from ~/.ssh/authorized_keys manually and update SSH_DEFAULT_KEY_PATH to use the new key.'
    );
    await logger.info(`New private key stored at ${newKey}`);

    await jobRepository.update({
      where: { id: jobId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        progress: 100,
        result: { keyPath: newKey },
      },
    });
  } catch (err: any) {
    await logger.error(`SSH key rotation failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
