import { Job } from 'bullmq';
import * as path from 'path';
import * as os from 'os';
import { prisma } from '../../lib/prisma.js';
import { JobLogger } from '../log.js';
import { BackupService } from '../../services/backup.js';

export async function handleBackupRestore(job: Job): Promise<void> {
  const { jobId, backupId } = job.data;
  const logger = new JobLogger(jobId);
  const service = new BackupService();

  const backup = await prisma.backup.findUnique({ where: { id: backupId } });
  if (!backup) throw new Error('Backup not found');
  if (backup.status !== 'COMPLETED') throw new Error(`Backup status is ${backup.status}, expected COMPLETED`);

  const meta = backup.metadata as any;
  const snapshotId = meta?.resticSnapshotId;

  await logger.info(`Restoring ${backup.type} backup...`);
  await logger.progress(10);

  switch (backup.type) {
    case 'POSTGRES_DUMP':
    case 'TF_STATE':
    case 'OPENBAO_SNAPSHOT': {
      if (!snapshotId) throw new Error('No restic snapshot ID in backup metadata');
      const targetDir = path.join(os.tmpdir(), `restore-${backupId}`);
      await service.restore(snapshotId, targetDir, logger);
      await logger.info(`Files restored to ${targetDir}`);
      if (backup.type === 'POSTGRES_DUMP') {
        await logger.info('Run: pg_restore --clean --if-exists -d $DATABASE_URL <dump-file>');
      } else if (backup.type === 'TF_STATE') {
        await logger.info('Terraform state files restored. Move to workspace dir if needed.');
      } else {
        await logger.info('Stop OpenBao → replace /opt/openbao/data → restart.');
      }
      break;
    }

    case 'VM_SNAPSHOT': {
      await logger.info('VM snapshot restore must be done via Proxmox UI or API.');
      const snapshots = meta?.vmSnapshots;
      if (snapshots) {
        for (const snap of snapshots) {
          await logger.info(`  VM ${snap.vmId}: snapshot "${snap.snapshotName}"`);
        }
      }
      break;
    }

    default:
      throw new Error(`Unsupported restore type: ${backup.type}`);
  }

  await logger.progress(100);
  await logger.info('Restore guidance complete.');
}
