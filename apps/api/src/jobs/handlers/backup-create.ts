import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import { JobLogger } from '../log.js';
import { BackupService } from '../../services/backup.js';
import { getDefaultStorage, createStorageFromTarget } from '../../services/backup-storage.js';
import type { BackupType } from '@prisma/client';

export async function handleBackupCreate(job: Job): Promise<void> {
  const { jobId, backupType, scheduleId } = job.data as {
    jobId: string;
    backupType: BackupType;
    scheduleId?: string;
  };
  const logger = new JobLogger(jobId);
  const service = new BackupService();

  // Get schedule if this is a scheduled run
  const schedule = scheduleId
    ? await prisma.backupSchedule.findUnique({ where: { id: scheduleId }, include: { target: true } })
    : null;

  // Get storage target
  const { storage, target } = schedule?.target
    ? { storage: createStorageFromTarget(schedule.target), target: schedule.target }
    : await getDefaultStorage();

  // Calculate expiry
  const retentionDays = schedule?.retentionDays ?? 7;
  const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000);

  // Create backup record
  const backup = await prisma.backup.create({
    data: {
      type: backupType,
      status: 'RUNNING',
      targetId: target.id,
      scheduleId,
      startedAt: new Date(),
      expiresAt,
    },
  });

  try {
    await logger.info(`Starting ${backupType} backup...`);
    await logger.progress(10);

    let result: { storagePath: string; checksum: string; sizeBytes: bigint };

    switch (backupType) {
      case 'POSTGRES_DUMP':
        result = await service.backupPostgres(storage, logger);
        break;

      case 'TF_STATE':
        result = await service.backupTfState(storage, logger);
        break;

      case 'OPENBAO_SNAPSHOT':
        result = await service.backupOpenBao(storage, logger);
        break;

      case 'VM_SNAPSHOT': {
        const config = schedule?.config as { vmIds?: number[] } | undefined;
        const vmResult = await service.backupVmSnapshots(logger, config);
        result = {
          storagePath: '',
          checksum: '',
          sizeBytes: 0n,
        };
        await prisma.backup.update({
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
          await prisma.backupSchedule.update({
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

    await prisma.backup.update({
      where: { id: backup.id },
      data: {
        status: 'COMPLETED',
        storagePath: result.storagePath,
        checksum: result.checksum,
        sizeBytes: result.sizeBytes,
        completedAt: new Date(),
      },
    });

    const sizeMB = Number(result.sizeBytes) / 1024 / 1024;
    await logger.info(`Backup completed: ${result.storagePath} (${sizeMB.toFixed(1)} MB)`);
    await logger.progress(100);

    if (schedule) {
      await prisma.backupSchedule.update({
        where: { id: schedule.id },
        data: { lastRunAt: new Date() },
      });
    }
  } catch (err: any) {
    await prisma.backup.update({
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
