import { Job } from 'bullmq';
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { prisma } from '../../lib/prisma.js';
import { JobLogger } from '../log.js';
import { buildSshArgs, resolveProviderKeyPath } from '../../services/deploy/ssh.js';

const PLAYBOOKS: Record<string, string> = {
  proxmox: '/app/infrastructure/ansible/playbooks/harden-proxmox.yaml',
  ol9: '/app/infrastructure/ansible/playbooks/harden-ol9.yaml',
};

export async function handleHardenServer(job: Job): Promise<void> {
  const { jobId, serverId, playbook = 'proxmox' } = job.data;
  const logger = new JobLogger(jobId);

  const server = await prisma.server.findUnique({
    where: { id: serverId },
    include: { provider: true },
  });

  if (!server) throw new Error('Server not found');

  await logger.info(`Hardening server: ${server.name} (${server.ipAddress})`);
  await logger.progress(10);

  await prisma.server.update({
    where: { id: serverId },
    data: { status: 'HARDENING' },
  });

  const creds = server.provider.credentials as Record<string, unknown>;
  const jumpHost = creds.sshJumpHost ? String(creds.sshJumpHost) : undefined;
  const providerKey = await resolveProviderKeyPath();
  const sshCommonArgs = buildSshArgs(providerKey, jumpHost, providerKey)
    .map((arg) => (arg.includes(' ') ? `"${arg}"` : arg))
    .join(' ');

  const inventoryDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harden-'));
  const inventoryPath = path.join(inventoryDir, 'inventory.ini');
  const playbookPath = PLAYBOOKS[playbook] ?? PLAYBOOKS.proxmox;

  if (!PLAYBOOKS[playbook]) {
    await logger.warn(`Unknown playbook '${playbook}', falling back to proxmox playbook`);
  }
  await logger.info(`Using playbook: ${playbookPath}`);

  const inventory = [
    '[harden]',
    `${server.ipAddress} ansible_user=${server.sshUser || 'root'} ansible_ssh_common_args='${sshCommonArgs}'`,
    '',
  ].join('\n');

  await fs.writeFile(inventoryPath, inventory, { mode: 0o600 });

  await logger.info('Running hardening playbook...');
  await logger.progress(30);

  const exitCode = await new Promise<number>((resolve, reject) => {
    const child = spawn('ansible-playbook', [
      '-i', inventoryPath,
      '--timeout', '30',
      playbookPath,
    ], {
      env: { ...process.env, ANSIBLE_HOST_KEY_CHECKING: 'False' },
    });

    child.stdout?.on('data', (data: Buffer) => {
      for (const line of data.toString().split('\n')) {
        if (line.trim()) logger.info(line.trim());
      }
    });

    child.stderr?.on('data', (data: Buffer) => {
      for (const line of data.toString().split('\n')) {
        if (line.trim()) logger.error(line.trim());
      }
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => resolve(code ?? 1));
  });

  // Best-effort cleanup
  await fs.rm(inventoryDir, { recursive: true, force: true }).catch(() => {});

  if (exitCode !== 0) {
    throw new Error(`Hardening playbook failed with exit code ${exitCode}`);
  }

  await logger.progress(80);

  await prisma.server.update({
    where: { id: serverId },
    data: {
      status: 'READY',
      hardened: true,
      hardenedAt: new Date(),
    },
  });

  await logger.info('Server hardened successfully');
  await logger.progress(100);
}
