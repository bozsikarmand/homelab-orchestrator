import { jobRepository } from '../../repositories/job.js';
import { serverRepository } from '../../repositories/server.js';
import { vmSnapshotScheduleRepository } from '../../repositories/vmSnapshotSchedule.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { JobLogger } from '../log.js';

const execFileAsync = promisify(execFile);

const SSH_KEY_PATH =
  process.env.SSH_DEFAULT_KEY_PATH || process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
const SSH_USER = process.env.SSH_DEFAULT_USER || 'root';

export async function handleVmSnapshot(job: {
  data: { jobId: string; serverId: string; vmId: number };
}): Promise<void> {
  const { jobId, serverId, vmId } = job.data;
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  const schedule = await vmSnapshotScheduleRepository.findFirst({
    where: { serverId, vmId, enabled: true },
  });
  if (!schedule) {
    await logger.warn('Snapshot schedule disabled or not found');
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: 'Schedule not found' },
    });
    return;
  }

  const server = await serverRepository.findUnique({
    where: { id: serverId },
    include: { provider: true },
  });
  if (!server?.provider) {
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: 'Provider not found' },
    });
    return;
  }

  const providerConfig = server.provider.credentials as Record<string, unknown>;
  const host = String(providerConfig.endpoint || server.ipAddress)
    .replace(/^https?:\/\//, '')
    .split(':')[0];
  const snapshotName = `homelab-${new Date().toISOString().replace(/[:.]/g, '-')}`;

  const validSnapshotName = (n: string) => /^[a-zA-Z0-9_-]+$/.test(n);
  if (!Number.isInteger(vmId) || vmId <= 0) {
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: 'Invalid VM ID' },
    });
    return;
  }
  if (!validSnapshotName(snapshotName)) {
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: 'Invalid generated snapshot name' },
    });
    return;
  }

  try {
    await logger.info(`Creating snapshot ${snapshotName} for VM ${vmId} on ${host}`);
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
        `${SSH_USER}@${host}`,
        'qm',
        'snapshot',
        String(vmId),
        snapshotName,
        '--description',
        'Homelab Orchestrator scheduled snapshot',
      ],
      { timeout: 300000 }
    );
    if (stdout) await logger.info(stdout);
    if (stderr) await logger.warn(stderr);

    // Cleanup old snapshots beyond retention
    const { stdout: listOut } = await execFileAsync(
      'ssh',
      [
        '-o',
        'StrictHostKeyChecking=accept-new',
        '-o',
        'UserKnownHostsFile=/dev/null',
        '-i',
        SSH_KEY_PATH,
        `${SSH_USER}@${host}`,
        'qm',
        'listsnapshot',
        String(vmId),
      ],
      { timeout: 120000 }
    );
    const snapshots = listOut
      .split('\n')
      .filter((l) => l.includes('homelab-'))
      .slice(0, -schedule.retentionCount);
    for (const line of snapshots) {
      const name = line.trim().split(/\s+/)[0];
      if (name && name.startsWith('homelab-')) {
        if (!validSnapshotName(name)) {
          await logger.warn(`Skipping snapshot with invalid name: ${name}`);
          continue;
        }
        await execFileAsync(
          'ssh',
          [
            '-o',
            'StrictHostKeyChecking=accept-new',
            '-o',
            'UserKnownHostsFile=/dev/null',
            '-i',
            SSH_KEY_PATH,
            `${SSH_USER}@${host}`,
            'qm',
            'delsnapshot',
            String(vmId),
            name,
          ],
          { timeout: 120000 }
        );
        await logger.info(`Deleted old snapshot ${name}`);
      }
    }

    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
  } catch (err: any) {
    await logger.error(`VM snapshot failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
