import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { prisma } from '../lib/prisma.js';
import { createProvider } from '../providers/registry.js';
import { encryptFile, computeChecksum, getFileSize } from './backup-crypto.js';
import { getDefaultStorage, type BackupStorage } from './backup-storage.js';
import { JobLogger } from '../jobs/log.js';
import type { BackupType, BackupTarget } from '@prisma/client';

const execFileAsync = promisify(execFile);

const TF_WORKSPACE_DIR = process.env.TF_WORKSPACE_DIR
  || path.join(process.env.HOME || '/var/lib/homelab-orchestrator', '.homelab-orchestrator/tf-workspaces');

interface BackupResult {
  storagePath: string;
  checksum: string;
  sizeBytes: bigint;
}

export class BackupService {

  /**
   * PostgreSQL database dump (custom format, compressed, encrypted).
   */
  async backupPostgres(
    storage: BackupStorage,
    logger: JobLogger,
  ): Promise<BackupResult> {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) throw new Error('DATABASE_URL not configured');

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const tmpDump = path.join(os.tmpdir(), `pg-${timestamp}.dump`);
    const tmpEnc = `${tmpDump}.enc`;
    const storageKey = `postgres/${timestamp}.dump.enc`;

    try {
      await logger.info('Running pg_dump...');
      await execFileAsync('pg_dump', [dbUrl, '-Fc', '-f', tmpDump], { timeout: 120000 });

      await logger.info('Encrypting backup...');
      await encryptFile(tmpDump, tmpEnc);

      const checksum = await computeChecksum(tmpEnc);
      const { sizeBytes } = await storage.write(storageKey, tmpEnc);

      return { storagePath: storageKey, checksum, sizeBytes };
    } finally {
      await fs.unlink(tmpDump).catch(() => {});
      await fs.unlink(tmpEnc).catch(() => {});
    }
  }

  /**
   * Terraform state backup (tar.gz of all workspaces, encrypted).
   */
  async backupTfState(
    storage: BackupStorage,
    logger: JobLogger,
  ): Promise<BackupResult> {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const tmpTar = path.join(os.tmpdir(), `tf-state-${timestamp}.tar.gz`);
    const tmpEnc = `${tmpTar}.enc`;
    const storageKey = `tf-state/${timestamp}.tar.gz.enc`;

    try {
      // Check if workspace dir exists and has content
      try {
        await fs.access(TF_WORKSPACE_DIR);
      } catch {
        throw new Error(`Terraform workspace directory not found: ${TF_WORKSPACE_DIR}`);
      }

      await logger.info('Archiving Terraform state...');
      await execFileAsync('tar', [
        '-czf', tmpTar,
        '-C', path.dirname(TF_WORKSPACE_DIR),
        path.basename(TF_WORKSPACE_DIR),
      ], { timeout: 120000 });

      await logger.info('Encrypting backup...');
      await encryptFile(tmpTar, tmpEnc);

      const checksum = await computeChecksum(tmpEnc);
      const { sizeBytes } = await storage.write(storageKey, tmpEnc);

      return { storagePath: storageKey, checksum, sizeBytes };
    } finally {
      await fs.unlink(tmpTar).catch(() => {});
      await fs.unlink(tmpEnc).catch(() => {});
    }
  }

  /**
   * OpenBao data backup via SSH (tar of /opt/openbao/data on the VM, encrypted).
   */
  async backupOpenBao(
    storage: BackupStorage,
    logger: JobLogger,
  ): Promise<BackupResult> {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const tmpTar = path.join(os.tmpdir(), `openbao-${timestamp}.tar.gz`);
    const tmpEnc = `${tmpTar}.enc`;
    const storageKey = `openbao/${timestamp}.tar.gz.enc`;

    try {
      // Find running OpenBao service
      const openbaoService = await prisma.service.findFirst({
        where: { catalogSlug: 'openbao', status: 'RUNNING' },
        include: { server: { include: { provider: true } } },
      });

      if (!openbaoService?.ipAddress) {
        throw new Error('No running OpenBao service found');
      }

      const creds = openbaoService.server.provider.credentials as Record<string, unknown>;
      const sshKeyPath = String(creds.sshPrivateKey ? '' : creds.sshKeyPath || '');

      // Build SSH command to tar the data dir on the remote VM
      const sshTarget = `deploy@${openbaoService.ipAddress}`;
      const sshArgs = [
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'UserKnownHostsFile=/dev/null',
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=10',
      ];

      // Add bastion if needed
      if (creds.sshJumpHost) {
        const jumpHost = String(creds.sshJumpHost);
        sshArgs.push('-o', `ProxyCommand=ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -W %h:%p '${jumpHost.replace(/'/g, "'\\''")}'`);
      }

      await logger.info(`Backing up OpenBao data from ${openbaoService.ipAddress}...`);

      // Stream tar from remote VM to local file
      await execFileAsync('ssh', [
        ...sshArgs,
        sshTarget,
        'sudo tar -czf - -C /opt/openbao data',
      ], {
        timeout: 300000,
        maxBuffer: 500 * 1024 * 1024, // 500MB
        encoding: 'buffer' as any,
      }).then(async ({ stdout }) => {
        await fs.writeFile(tmpTar, stdout as unknown as Buffer);
      });

      await logger.info('Encrypting backup...');
      await encryptFile(tmpTar, tmpEnc);

      const checksum = await computeChecksum(tmpEnc);
      const { sizeBytes } = await storage.write(storageKey, tmpEnc);

      return { storagePath: storageKey, checksum, sizeBytes };
    } finally {
      await fs.unlink(tmpTar).catch(() => {});
      await fs.unlink(tmpEnc).catch(() => {});
    }
  }

  /**
   * Proxmox VM snapshots for all managed VMs.
   */
  async backupVmSnapshots(
    logger: JobLogger,
    config?: { vmIds?: number[] },
  ): Promise<{ vmSnapshots: Array<{ vmId: number; snapshotName: string }> }> {
    const timestamp = new Date().toISOString().replace(/[:.T]/g, '').slice(0, 15);
    const snapshotName = `backup-${timestamp}`;

    // Find all running services with VM IDs, or use config-specified VMs
    let vmIds: number[] = config?.vmIds ?? [];

    if (vmIds.length === 0) {
      const services = await prisma.service.findMany({
        where: { status: 'RUNNING', vmId: { not: null } },
        select: { vmId: true, server: { include: { provider: true } } },
      });

      vmIds = services.map((s) => s.vmId!);
    }

    if (vmIds.length === 0) {
      throw new Error('No VMs to snapshot');
    }

    // Get provider (assume single Proxmox provider for now)
    const provider = await prisma.provider.findFirst({
      where: { type: 'PROXMOX', status: 'CONNECTED' },
    });

    if (!provider) throw new Error('No connected Proxmox provider found');

    const infra = createProvider(
      provider.type,
      provider.credentials as Record<string, unknown>,
    );

    const results: Array<{ vmId: number; snapshotName: string }> = [];

    for (const vmId of vmIds) {
      try {
        await logger.info(`Creating snapshot '${snapshotName}' for VM ${vmId}...`);
        await infra.createSnapshot(String(vmId), snapshotName, 'Automated backup');
        results.push({ vmId, snapshotName });
      } catch (err: any) {
        await logger.warn(`Snapshot failed for VM ${vmId}: ${err.message}`);
      }
    }

    infra.disconnect();
    return { vmSnapshots: results };
  }

  /**
   * Cleanup expired backups based on retention policy.
   */
  async cleanupExpired(logger: JobLogger): Promise<number> {
    const expired = await prisma.backup.findMany({
      where: {
        status: 'COMPLETED',
        expiresAt: { lt: new Date() },
      },
      include: { target: true },
    });

    let cleaned = 0;

    for (const backup of expired) {
      try {
        if (backup.target && backup.storagePath) {
          const { createStorageFromTarget } = await import('./backup-storage.js');
          const storage = createStorageFromTarget(backup.target);
          await storage.delete(backup.storagePath);
        }

        await prisma.backup.update({
          where: { id: backup.id },
          data: { status: 'EXPIRED' },
        });

        cleaned++;
      } catch (err: any) {
        await logger.warn(`Failed to clean backup ${backup.id}: ${err.message}`);
      }
    }

    // Cleanup old VM snapshots
    const vmSchedule = await prisma.backupSchedule.findFirst({
      where: { type: 'VM_SNAPSHOT', enabled: true },
    });

    if (vmSchedule) {
      const cutoff = new Date(Date.now() - vmSchedule.retentionDays * 24 * 60 * 60 * 1000);
      const oldVmBackups = await prisma.backup.findMany({
        where: {
          type: 'VM_SNAPSHOT',
          status: 'COMPLETED',
          createdAt: { lt: cutoff },
        },
      });

      for (const backup of oldVmBackups) {
        const meta = backup.metadata as any;
        if (meta?.vmSnapshots) {
          const provider = await prisma.provider.findFirst({
            where: { type: 'PROXMOX', status: 'CONNECTED' },
          });

          if (provider) {
            const infra = createProvider(provider.type, provider.credentials as Record<string, unknown>);
            for (const snap of meta.vmSnapshots) {
              try {
                await infra.deleteSnapshot(String(snap.vmId), snap.snapshotName);
              } catch { /* snapshot may already be gone */ }
            }
            infra.disconnect();
          }
        }

        await prisma.backup.update({
          where: { id: backup.id },
          data: { status: 'EXPIRED' },
        });
        cleaned++;
      }
    }

    await logger.info(`Cleaned up ${cleaned} expired backup(s)`);
    return cleaned;
  }
}
