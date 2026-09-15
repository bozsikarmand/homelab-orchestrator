import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const backupServiceMock = vi.hoisted(() => ({
  backupPostgres: vi.fn(),
  backupPostgresBasebackup: vi.fn(),
  backupTfState: vi.fn(),
  backupOpenBao: vi.fn(),
  backupServiceData: vi.fn(),
  backupOracleApex: vi.fn(),
  backupVmSnapshots: vi.fn(),
  cleanupExpired: vi.fn(),
  restore: vi.fn(),
  check: vi.fn(),
}));

vi.mock('../../services/backup.js', () => ({
  BackupService: class {
    backupPostgres = backupServiceMock.backupPostgres;
    backupPostgresBasebackup = backupServiceMock.backupPostgresBasebackup;
    backupTfState = backupServiceMock.backupTfState;
    backupOpenBao = backupServiceMock.backupOpenBao;
    backupServiceData = backupServiceMock.backupServiceData;
    backupOracleApex = backupServiceMock.backupOracleApex;
    backupVmSnapshots = backupServiceMock.backupVmSnapshots;
    cleanupExpired = backupServiceMock.cleanupExpired;
    restore = backupServiceMock.restore;
    check = backupServiceMock.check;
  },
}));

vi.mock('../../services/monitor.js', () => ({
  MonitorService: class {
    cleanup = monitorCleanupMock;
  },
}));

const monitorCleanupMock = vi.hoisted(() => vi.fn());

const loggerMock = vi.hoisted(() => ({
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  progress: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../log.js', () => ({
  JobLogger: class {
    info = loggerMock.info;
    warn = loggerMock.warn;
    error = loggerMock.error;
    progress = loggerMock.progress;
  },
}));

vi.mock('../../repositories/backup.js', () => ({
  backupRepository: {
    create: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
  },
}));

vi.mock('../../repositories/backupSchedule.js', () => ({
  backupScheduleRepository: {
    findUnique: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
  },
}));

import { backupRepository } from '../../repositories/backup.js';
import { backupScheduleRepository } from '../../repositories/backupSchedule.js';
import { handleBackupCleanup } from './backup-cleanup.js';
import { handleBackupCreate } from './backup-create.js';

const backups = backupRepository as any;
const schedules = backupScheduleRepository as any;

const job = (data: Record<string, unknown>): any => ({ data });

beforeEach(() => {
  vi.clearAllMocks();
  backups.create.mockResolvedValue({ id: 'backup-1' });
  const okResult = { snapshotId: 'snap-1', storagePath: 'restic:snap-1', sizeBytes: BigInt(2048) };
  backupServiceMock.backupPostgres.mockResolvedValue(okResult);
  backupServiceMock.backupTfState.mockResolvedValue(okResult);
  backupServiceMock.backupOpenBao.mockResolvedValue(okResult);
});

afterEach(() => {
  delete process.env.MAX_BACKUP_RETENTION_DAYS;
});

describe('handleBackupCreate', () => {
  it('runs a postgres dump and records the completed backup', async () => {
    await handleBackupCreate(job({ jobId: 'j1', backupType: 'POSTGRES_DUMP' }));

    expect(backupServiceMock.backupPostgres).toHaveBeenCalled();
    expect(backups.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'POSTGRES_DUMP',
        status: 'RUNNING',
        expiresAt: expect.any(Date),
      }),
    });
    expect(backups.update).toHaveBeenCalledWith({
      where: { id: 'backup-1' },
      data: expect.objectContaining({
        status: 'COMPLETED',
        storagePath: 'restic:snap-1',
        sizeBytes: BigInt(2048),
        metadata: { resticSnapshotId: 'snap-1' },
      }),
    });
  });

  it('applies the global retention cap over the schedule retention', async () => {
    process.env.MAX_BACKUP_RETENTION_DAYS = '3';
    schedules.findUnique.mockResolvedValue({ id: 'sch-1', retentionDays: 30 });

    await handleBackupCreate(job({ jobId: 'j1', backupType: 'TF_STATE', scheduleId: 'sch-1' }));

    const { expiresAt } = backups.create.mock.calls[0][0].data;
    const days = (expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(2);
    expect(days).toBeLessThanOrEqual(3.01);
    expect(schedules.update).toHaveBeenCalledWith({
      where: { id: 'sch-1' },
      data: { lastRunAt: expect.any(Date) },
    });
  });

  it('routes VM_SNAPSHOT backups through the snapshot path with metadata', async () => {
    backupServiceMock.backupVmSnapshots.mockResolvedValue({
      vmSnapshots: [{ vmId: 100, snapshotName: 'backup-x' }],
    });

    await handleBackupCreate(job({ jobId: 'j1', backupType: 'VM_SNAPSHOT' }));

    expect(backups.update).toHaveBeenCalledWith({
      where: { id: 'backup-1' },
      data: expect.objectContaining({
        status: 'COMPLETED',
        metadata: { vmSnapshots: [{ vmId: 100, snapshotName: 'backup-x' }] },
      }),
    });
  });

  it('rejects unsupported backup types and marks the backup failed', async () => {
    await expect(handleBackupCreate(job({ jobId: 'j1', backupType: 'NOPE' }))).rejects.toThrow(
      /Unsupported backup type/
    );

    expect(backups.update).toHaveBeenCalledWith({
      where: { id: 'backup-1' },
      data: expect.objectContaining({ status: 'FAILED' }),
    });
  });

  it('requires a serviceId for APEX backups', async () => {
    await expect(
      handleBackupCreate(job({ jobId: 'j1', backupType: 'APEX_EXPORT' }))
    ).rejects.toThrow(/requires config.serviceId/);
  });

  it('marks backups failed when the service throws', async () => {
    backupServiceMock.backupOpenBao.mockRejectedValue(new Error('bao unreachable'));

    await expect(
      handleBackupCreate(job({ jobId: 'j1', backupType: 'OPENBAO_SNAPSHOT' }))
    ).rejects.toThrow(/bao unreachable/);

    expect(backups.update).toHaveBeenCalledWith({
      where: { id: 'backup-1' },
      data: expect.objectContaining({ status: 'FAILED', error: 'bao unreachable' }),
    });
  });
});

describe('handleBackupCleanup', () => {
  it('runs backup expiry cleanup plus monitoring housekeeping', async () => {
    backupServiceMock.cleanupExpired.mockResolvedValue(4);
    monitorCleanupMock.mockResolvedValue(1500);

    await handleBackupCleanup(job({ jobId: 'j1' }));

    expect(backupServiceMock.cleanupExpired).toHaveBeenCalled();
    expect(monitorCleanupMock).toHaveBeenCalled();
    expect(loggerMock.info).toHaveBeenCalledWith(expect.stringContaining('4 expired'));
    expect(loggerMock.info).toHaveBeenCalledWith(expect.stringContaining('1500'));
  });
});
