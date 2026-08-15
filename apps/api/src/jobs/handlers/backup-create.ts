import { backupRepository } from '../../repositories/backup.js';
import { backupScheduleRepository } from '../../repositories/backupSchedule.js';
import { Job } from 'bullmq';
import { JobLogger } from '../log.js';
import { BackupService } from '../../services/backup.js';
import type { BackupType } from '../../generated/prisma/client.js';

export async function handleBackupCreate(job: Job): Promise<void> {
  const { jobId, backupType, scheduleId } = job.data as {
    jobId: string;
    backupType: BackupType;
    scheduleId?: string;
  };
  const logger = new JobLogger(jobId);
  const service = new BackupService();

  const schedule = scheduleId
    ? await backupScheduleRepository.findUnique({ where: { id: scheduleId } })
    : null;

  // F-P3-009: apply a global maximum retention policy if configured.
  const maxRetention = Number(process.env.MAX_BACKUP_RETENTION_DAYS) || 0;
  const scheduleRetention = schedule?.retentionDays ?? 7;
  const retentionDays =
    maxRetention > 0 ? Math.min(scheduleRetention, maxRetention) : scheduleRetention;
  const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000);

  const backup = await backupRepository.create({
    data: {
      type: backupType,
      status: 'RUNNING',
      scheduleId,
      startedAt: new Date(),
      expiresAt,
    },
  });

  try {
    await logger.info(`Starting ${backupType} backup...`);
    await logger.progress(10);

    let result: { snapshotId: string; storagePath: string; sizeBytes: bigint };

    switch (backupType) {
      case 'POSTGRES_DUMP':
        result = await service.backupPostgres(logger);
        break;

      case 'POSTGRES_BASEBACKUP':
        result = await service.backupPostgresBasebackup(logger);
        break;

      case 'TF_STATE':
        result = await service.backupTfState(logger);
        break;

      case 'OPENBAO_SNAPSHOT':
        result = await service.backupOpenBao(logger);
        break;

      case 'SERVICE_DATA':
        result = await service.backupServiceData(logger, job.data.config);
        break;

      case 'ORACLE_EXPDB':
      case 'APEX_EXPORT': {
        const apexConfig = job.data.config as
          { serviceId?: string; method?: 'expdp' | 'rman' } | undefined;
        if (!apexConfig?.serviceId) {
          throw new Error('ORACLE_EXPDB/APEX_EXPORT backup requires config.serviceId');
        }
        result = await service.backupOracleApex(logger, {
          serviceId: apexConfig.serviceId,
          method: backupType === 'ORACLE_EXPDB' ? 'expdp' : 'expdp',
          includeApexExport: backupType === 'APEX_EXPORT' || backupType === 'ORACLE_EXPDB',
        });
        break;
      }

      case 'VM_SNAPSHOT': {
        const config = schedule?.config as { vmIds?: number[] } | undefined;
        const vmResult = await service.backupVmSnapshots(logger, config);
        await backupRepository.update({
          where: { id: backup.id },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            metadata: vmResult,
          },
        });
        await logger.info(`VM snapshots created: ${vmResult.vmSnapshots.length}`);
        await logger.progress(100);
        if (schedule) {
          await backupScheduleRepository.update({
            where: { id: schedule.id },
            data: { lastRunAt: new Date() },
          });
        }
        return;
      }

      default:
        throw new Error(`Unsupported backup type: ${backupType}`);
    }

    await logger.progress(90);

    await backupRepository.update({
      where: { id: backup.id },
      data: {
        status: 'COMPLETED',
        storagePath: result.storagePath,
        sizeBytes: result.sizeBytes,
        completedAt: new Date(),
        // serviceId in metadata links oracle/apex backups to their service
        // (per-service listing + restore-drill selection).
        metadata: {
          resticSnapshotId: result.snapshotId,
          ...((job.data.config as { serviceId?: string } | undefined)?.serviceId
            ? { serviceId: (job.data.config as { serviceId: string }).serviceId }
            : {}),
        },
      },
    });

    const sizeMB = Number(result.sizeBytes) / 1024 / 1024;
    await logger.info(`Backup completed: ${result.storagePath} (${sizeMB.toFixed(1)} MB)`);
    await logger.progress(100);

    if (schedule) {
      await backupScheduleRepository.update({
        where: { id: schedule.id },
        data: { lastRunAt: new Date() },
      });
    }
  } catch (err: any) {
    await backupRepository.update({
      where: { id: backup.id },
      data: {
        status: 'FAILED',
        error: err.message,
        completedAt: new Date(),
      },
    });
    throw err;
  }
}
