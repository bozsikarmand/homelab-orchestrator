import { Command } from 'commander';
import { api } from '../lib/client.js';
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

export const backupCommand = new Command('backup').description('Manage orchestrator backups');

backupCommand
  .command('list')
  .description('List recent backups')
  .option('-l, --limit <n>', 'Number of backups to show', '20')
  .action(async (options) => {
    const limit = parseInt(options.limit, 10);
    const data = await api.get<{
      backups: Array<{
        id: string;
        type: string;
        status: string;
        sizeBytes: string | null;
        schedule?: { name: string } | null;
        createdAt: string;
      }>;
      total: number;
    }>(`/backups?limit=${limit}`);

    if (data.backups.length === 0) {
      console.log('No backups found.');
      return;
    }

    console.table(
      data.backups.map((b) => ({
        id: b.id.slice(0, 8),
        type: b.type,
        status: b.status,
        sizeMB: b.sizeBytes ? (Number(b.sizeBytes) / 1024 / 1024).toFixed(1) : '-',
        schedule: b.schedule?.name || '-',
        createdAt: b.createdAt,
      }))
    );
    console.log(`Total: ${data.total}`);
  });

backupCommand
  .command('trigger <type>')
  .description(`Trigger a backup job. Types: ${VALID_BACKUP_TYPES.join(', ')}`)
  .option(
    '--service-id <id>',
    'Service ID for service-specific backups (ORACLE_EXPDB, APEX_EXPORT, SERVICE_DATA)'
  )
  .action(async (type: string, options) => {
    if (!VALID_BACKUP_TYPES.includes(type as BackupType)) {
      console.error(`Invalid backup type: ${type}`);
      console.error(`Valid types: ${VALID_BACKUP_TYPES.join(', ')}`);
      process.exit(1);
    }

    const payload: { type: BackupType; serviceId?: string } = { type: type as BackupType };
    if (options.serviceId) payload.serviceId = options.serviceId;

    const data = await api.post<{ success: boolean; jobId: string }>('/backups', payload);
    console.log(`Backup job queued: ${data.jobId}`);
    console.log(`Type: ${type}`);
  });

backupCommand
  .command('restore <id>')
  .description('Trigger a restore job for a completed backup')
  .action(async (id: string) => {
    const data = await api.post<{ success: boolean; jobId: string }>(`/backups/${id}/restore`);
    console.log(`Restore job queued: ${data.jobId}`);
    console.log(`Backup: ${id}`);
  });

backupCommand
  .command('verify <id>')
  .description('Verify a restic backup snapshot')
  .action(async (id: string) => {
    const data = await api.post<{ valid: boolean; snapshotId?: string }>(`/backups/${id}/verify`);
    console.log(`Snapshot: ${data.snapshotId || '-'}`);
    console.log(`Valid: ${data.valid}`);
  });

backupCommand
  .command('bulk <action> <ids>')
  .description('Bulk action on backups: delete|verify|drill (comma-separated IDs)')
  .action(async (action: string, ids: string) => {
    const validActions = ['delete', 'verify', 'drill'] as const;
    type BulkAction = (typeof validActions)[number];
    if (!validActions.includes(action as BulkAction)) {
      console.error(`Invalid action: ${action}. Use: delete, verify, drill`);
      process.exit(1);
    }

    const idList = ids
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (idList.length === 0) {
      console.error('No IDs provided');
      process.exit(1);
    }

    const data = await api.post<{
      success: boolean;
      deleted?: number;
      skipped?: string[];
      results?: Array<{ id: string; valid: boolean; snapshotId?: string }>;
    }>('/backups/bulk-action', { action, ids: idList });

    if (action === 'delete') {
      console.log(`Deleted ${data.deleted ?? 0} backups`);
      if (data.skipped && data.skipped.length > 0) {
        console.log(`Skipped (locked): ${data.skipped.join(', ')}`);
      }
    } else {
      console.table(data.results || []);
    }
  });
