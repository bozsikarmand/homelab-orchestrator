import { Job } from 'bullmq';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { prisma } from '../../lib/prisma.js';
import { JobLogger } from '../log.js';
import { decryptFile } from '../../services/backup-crypto.js';
import { createStorageFromTarget } from '../../services/backup-storage.js';

const execFileAsync = promisify(execFile);

export async function handleBackupRestore(job: Job): Promise<void> {
  const { jobId, backupId } = job.data;
  const logger = new JobLogger(jobId);

  const backup = await prisma.backup.findUnique({
    where: { id: backupId },
    include: { target: true },
  });

  if (!backup) throw new Error('Backup not found');
  if (backup.status !== 'COMPLETED') throw new Error(`Backup status is ${backup.status}, expected COMPLETED`);
  if (!backup.target || !backup.storagePath) throw new Error('Backup has no storage path or target');

  const storage = createStorageFromTarget(backup.target);
  const timestamp = Date.now();

  await logger.info(`Restoring ${backup.type} backup from ${backup.storagePath}...`);
  await logger.progress(10);

  const tmpEnc = path.join(os.tmpdir(), `restore-${timestamp}.enc`);
  const tmpData = path.join(os.tmpdir(), `restore-${timestamp}.data`);

  try {
    await logger.info('Downloading backup...');
    await storage.read(backup.storagePath, tmpEnc);
    await logger.progress(30);

    await logger.info('Decrypting...');
    await decryptFile(tmpEnc, tmpData);
    await logger.progress(50);

    switch (backup.type) {
      case 'POSTGRES_DUMP': {
        const dbUrl = process.env.DATABASE_URL;
        if (!dbUrl) throw new Error('DATABASE_URL not configured');

        await logger.info('Restoring PostgreSQL database...');
        await execFileAsync('pg_restore', [
          '--clean', '--if-exists',
          '-d', dbUrl,
          tmpData,
        ], { timeout: 300000 });
        break;
      }

      case 'TF_STATE': {
        const tfDir = path.join(
          process.env.HOME || '/var/lib/homelab-orchestrator',
          '.homelab-orchestrator',
        );
        await logger.info('Restoring Terraform state...');
        await execFileAsync('tar', ['-xzf', tmpData, '-C', tfDir], { timeout: 120000 });
        break;
      }

      case 'OPENBAO_SNAPSHOT': {
        await logger.info('OpenBao restore requires manual SSH access to the VM.');
        await logger.info('Steps: 1) Stop OpenBao container  2) Extract backup to /opt/openbao/data  3) Restart');
        await logger.warn('Automated OpenBao restore not yet implemented — file downloaded and decrypted');
        break;
      }

      case 'VM_SNAPSHOT': {
        await logger.info('VM snapshot restore must be done via Proxmox UI or API');
        await logger.warn('Use: POST /api/backups/:id/restore with specific vmId parameter');
        break;
      }

      default:
        throw new Error(`Unsupported restore type: ${backup.type}`);
    }

    await logger.progress(90);
    await logger.info('Restore completed');
    await logger.progress(100);

  } finally {
    await fs.unlink(tmpEnc).catch(() => {});
    await fs.unlink(tmpData).catch(() => {});
  }
}
