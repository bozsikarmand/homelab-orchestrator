import { serverRepository } from '../../repositories/server.js';
import { Job } from 'bullmq';
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { stringify as stringifyYaml } from 'yaml';
import { JobLogger } from '../log.js';
import { buildSshArgs, resolveProviderKeyPath } from '../../services/deploy/ssh.js';

const IPV4_CIDR_RE =
  /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)(?:\/(?:[0-9]|[1-2][0-9]|3[0-2]))?$/;
const POSIX_USERNAME_RE = /^[a-z_][a-z0-9_-]{0,31}$/;

function validateInputs(ipAddress: string, sshUser: string): void {
  if (!IPV4_CIDR_RE.test(ipAddress)) {
    throw new Error(`Invalid server IP address: ${ipAddress}`);
  }
  if (!POSIX_USERNAME_RE.test(sshUser)) {
    throw new Error(`Invalid SSH user: ${sshUser}`);
  }
}

const PLAYBOOKS: Record<string, string> = {
  proxmox: '/app/infrastructure/ansible/playbooks/harden-proxmox.yaml',
  ol9: '/app/infrastructure/ansible/playbooks/harden-ol9.yaml',
};

export async function handleHardenServer(job: Job): Promise<void> {
  const { jobId, serverId, playbook = 'proxmox' } = job.data;
  const logger = new JobLogger(jobId);

  const server = await serverRepository.findUnique({
    where: { id: serverId },
    include: { provider: true },
  });

  if (!server) throw new Error('Server not found');

  await logger.info(`Hardening server: ${server.name} (${server.ipAddress})`);
  await logger.progress(10);

  await serverRepository.update({
    where: { id: serverId },
    data: { status: 'HARDENING' },
  });

  // A failed run must not leave the server stuck in HARDENING — the UI only
  // offers the Harden action in READY/CONNECTED state, so the operator would
  // have no way to retry without a manual DB fix.
  const restoreReady = async () => {
    await serverRepository.update({
      where: { id: serverId },
      data: { status: 'READY' },
    });
  };

  try {
    const creds = server.provider.credentials as Record<string, unknown>;
    const jumpHost = creds.sshJumpHost ? String(creds.sshJumpHost) : undefined;
    const providerKey = await resolveProviderKeyPath();
    const sshCommonArgs = buildSshArgs(providerKey, jumpHost, providerKey).join(' ');

    const sshUser = server.sshUser || 'root';
    validateInputs(server.ipAddress, sshUser);
    const ansibleHost = server.ipAddress.includes('/')
      ? server.ipAddress.split('/')[0]
      : server.ipAddress;

    const inventoryDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harden-'));
    const inventoryPath = path.join(inventoryDir, 'inventory.yml');
    const playbookPath = PLAYBOOKS[playbook] ?? PLAYBOOKS.proxmox;

    if (!PLAYBOOKS[playbook]) {
      await logger.warn(`Unknown playbook '${playbook}', falling back to proxmox playbook`);
    }
    await logger.info(`Using playbook: ${playbookPath}`);

    const inventory = stringifyYaml({
      harden: {
        hosts: {
          target: {
            ansible_host: ansibleHost,
            ansible_user: sshUser,
            ansible_ssh_common_args: sshCommonArgs,
          },
        },
      },
    });

    await fs.writeFile(inventoryPath, inventory, { mode: 0o600 });

    await logger.info('Running hardening playbook...');
    await logger.progress(30);

    let noHostsMatched = false;
    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(
        'ansible-playbook',
        ['-i', inventoryPath, '--timeout', '30', playbookPath],
        {
          env: { ...process.env, ANSIBLE_HOST_KEY_CHECKING: 'False' },
        }
      );

      child.stdout?.on('data', (data: Buffer) => {
        for (const line of data.toString().split('\n')) {
          if (line.trim()) logger.info(line.trim());
        }
        // ansible exits 0 when a play matches no hosts — treat that as a
        // failure instead of reporting a successful no-op hardening.
        if (/no hosts matched/i.test(data.toString())) noHostsMatched = true;
      });

      child.stderr?.on('data', (data: Buffer) => {
        for (const line of data.toString().split('\n')) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          // ansible emits routine noise on stderr (interpreter discovery,
          // deprecation notices); only genuine problems should surface as
          // errors in the job log.
          if (/WARNING|DEPRECATION|deprecation/.test(trimmed)) {
            logger.warn(trimmed);
          } else {
            logger.error(trimmed);
          }
        }
      });

      child.on('error', (err) => reject(err));
      child.on('close', (code) => resolve(code ?? 1));
    });

    if (noHostsMatched) {
      await fs.rm(inventoryDir, { recursive: true, force: true }).catch(() => {});
      throw new Error(
        'Hardening playbook matched no hosts — the playbook "hosts:" selector does not match the generated inventory group'
      );
    }

    // Best-effort cleanup
    await fs.rm(inventoryDir, { recursive: true, force: true }).catch(() => {});

    if (exitCode !== 0) {
      throw new Error(`Hardening playbook failed with exit code ${exitCode}`);
    }

    await logger.progress(80);

    await serverRepository.update({
      where: { id: serverId },
      data: {
        status: 'READY',
        hardened: true,
        hardenedAt: new Date(),
      },
    });

    await logger.info('Server hardened successfully');
    await logger.progress(100);
  } catch (err) {
    await restoreReady();
    throw err;
  }
}
