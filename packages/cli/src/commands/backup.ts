import { Command } from 'commander';
import { prisma } from '../lib/prisma.js';
import { jobQueue } from '../lib/queue.js';
import type { BackupType } from '../../../../apps/api/src/generated/prisma/client.js';

const VALID_BACKUP_TYPES: BackupType[] = [
  'POSTGRES_DUMP',
  'POSTGRES_BASEBACKUP',
  'TF_STATE',
  'OPENBAO_SNAPSHOT',
  'VM_SNAPSHOT',
  'CONFIG_FILES',
  'SERVICE_DATA',
  'ORACLE_EXPDB',
  'APEX_EXPORT',
];

export const backupCommand = new Command('backup')
  .description('Manage orchestrator backups');

backupCommand
  .command('list')
  .description('List recent backups')
  .option('-l, --limit <n>', 'Number of backups to show', '20')
  .action(async (options) => {
    const backups = await prisma.backup.findMany({
      take: parseInt(options.limit, 10),
      orderBy: { createdAt: 'desc' },
      include: { schedule: { select: { name: true } } },
    });

    if (backups.length === 0) {
      console.log('No backups found.');
      return;
    }

    console.table(
      backups.map((b) => ({
        id: b.id.slice(0, 8),
        type: b.type,
        status: b.status,
        sizeMB: b.sizeBytes ? (Number(b.sizeBytes) / 1024 / 1024).toFixed(1) : '-',
        schedule: b.schedule?.name || '-',
        createdAt: b.createdAt.toISOString(),
      })),
    );
  });

backupCommand
  .command('trigger <type>')
  .description(`Trigger a backup job. Types: ${VALID_BACKUP_TYPES.join(', ')}`)
  .option('--service-id <id>', 'Service ID for service-specific backups (ORACLE_EXPDB, APEX_EXPORT, SERVICE_DATA)')
  .action(async (type: string, options) => {
    if (!VALID_BACKUP_TYPES.includes(type as BackupType)) {
      console.error(`Invalid backup type: ${type}`);
      console.error(`Valid types: ${VALID_BACKUP_TYPES.join(', ')}`);
      process.exit(1);
    }

    const payload: Record<string, unknown> = { backupType: type };
    if (options.serviceId) payload.serviceId = options.serviceId;

    const bullJob = await jobQueue.add('backup-create', {
      jobId: `cli-backup-${Date.now()}`,
      backupType: type,
      config: payload,
    });

    console.log(`Backup job queued: ${bullJob.id}`);
    console.log(`Type: ${type}`);
    process.exit(0);
  });

backupCommand
  .command('restore <id>')
  .description('Trigger a restore job for a completed backup')
  .action(async (id: string) => {
    const backup = await prisma.backup.findFirst({
      where: { id: { startsWith: id } },
    });

    if (!backup) {
      console.error(`Backup not found: ${id}`);
      process.exit(1);
    }

    if (backup.status !== 'COMPLETED') {
      console.error(`Backup is ${backup.status}; only COMPLETED backups can be restored.`);
      process.exit(1);
    }

    const bullJob = await jobQueue.add('backup-restore', {
      jobId: `cli-restore-${Date.now()}`,
      backupId: backup.id,
    });

    console.log(`Restore job queued: ${bullJob.id}`);
    console.log(`Backup: ${backup.type} (${backup.id})`);
    process.exit(0);
  });
