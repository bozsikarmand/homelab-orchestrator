import { vi, describe, it, expect, beforeEach } from 'vitest';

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

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../../repositories/backup.js', () => ({
  backupRepository: repoMockH(['findUnique']),
}));
vi.mock('../../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findFirst', 'findUnique']),
}));

const backupServiceMock = vi.hoisted(() => ({
  restore: vi.fn(),
}));
vi.mock('../../services/backup.js', () => ({
  BackupService: class {
    restore = backupServiceMock.restore;
  },
}));

const apexCommonMock = vi.hoisted(() => ({
  resolveApexTargets: vi.fn(),
  runOnDb: vi.fn(),
  scpToDb: vi.fn(),
  uploadRuntimeScript: vi.fn(),
  getApexPdbName: vi.fn(() => 'ORCLPDB1'),
}));
vi.mock('../../services/apex/common.js', () => apexCommonMock);

const fsMock = vi.hoisted(() => ({ readdir: vi.fn() }));
vi.mock('fs/promises', () => ({ ...fsMock, default: fsMock }));

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock }));

import { backupRepository } from '../../repositories/backup.js';
import { serviceRepository } from '../../repositories/service.js';
import { handleBackupRestore } from './backup-restore.js';

const backups = backupRepository as any;
const services = serviceRepository as any;

const job = (data: Record<string, unknown>): any => ({ data });

beforeEach(() => {
  vi.clearAllMocks();
  execFileMock.mockImplementation(
    (
      _c: string,
      _a: string[],
      oOrCb: unknown,
      maybeCb?: (e: Error | null, v?: unknown) => void
    ) => {
      const cb = (typeof oOrCb === 'function' ? oOrCb : maybeCb) as (
        e: Error | null,
        v?: unknown
      ) => void;
      cb(null, { stdout: '', stderr: '' });
    }
  );
});

describe('handleBackupRestore', () => {
  it('validates the backup record', async () => {
    backups.findUnique.mockResolvedValueOnce(null);
    await expect(handleBackupRestore(job({ jobId: 'j1', backupId: 'b-9' }))).rejects.toThrow(
      /Backup not found/
    );

    backups.findUnique.mockResolvedValue({ id: 'b-1', type: 'POSTGRES_DUMP', status: 'RUNNING' });
    await expect(handleBackupRestore(job({ jobId: 'j1', backupId: 'b-1' }))).rejects.toThrow(
      /expected COMPLETED/
    );
  });

  it.each(['POSTGRES_DUMP', 'TF_STATE', 'OPENBAO_SNAPSHOT'])(
    'restores %s snapshots into a staging dir with guidance',
    async (type) => {
      backups.findUnique.mockResolvedValue({
        id: 'b-1',
        type,
        status: 'COMPLETED',
        metadata: { resticSnapshotId: 'snap-1' },
      });

      await handleBackupRestore(job({ jobId: 'j1', backupId: 'b-1' }));

      expect(backupServiceMock.restore).toHaveBeenCalledWith(
        'snap-1',
        expect.stringContaining('restore-b-1'),
        expect.anything()
      );
    }
  );

  it('requires a snapshot id for restic-based restores', async () => {
    backups.findUnique.mockResolvedValue({
      id: 'b-1',
      type: 'POSTGRES_DUMP',
      status: 'COMPLETED',
      metadata: {},
    });
    await expect(handleBackupRestore(job({ jobId: 'j1', backupId: 'b-1' }))).rejects.toThrow(
      /No restic snapshot ID/
    );
  });

  it('lists VM snapshots for operator-driven restore', async () => {
    backups.findUnique.mockResolvedValue({
      id: 'b-1',
      type: 'VM_SNAPSHOT',
      status: 'COMPLETED',
      metadata: { vmSnapshots: [{ vmId: 100, snapshotName: 'backup-x' }] },
    });

    await handleBackupRestore(job({ jobId: 'j1', backupId: 'b-1' }));

    expect(loggerMock.info).toHaveBeenCalledWith(expect.stringContaining('VM 100'));
    expect(loggerMock.info).toHaveBeenCalledWith(expect.stringContaining('backup-x'));
  });

  it('rejects unsupported restore types', async () => {
    backups.findUnique.mockResolvedValue({ id: 'b-1', type: 'NOPE', status: 'COMPLETED' });
    await expect(handleBackupRestore(job({ jobId: 'j1', backupId: 'b-1' }))).rejects.toThrow(
      /Unsupported restore type/
    );
  });

  it('SERVICE_DATA requires a running game-server', async () => {
    backups.findUnique.mockResolvedValue({
      id: 'b-1',
      type: 'SERVICE_DATA',
      status: 'COMPLETED',
      metadata: { resticSnapshotId: 'snap-1' },
    });
    services.findFirst.mockResolvedValue(null);
    await expect(handleBackupRestore(job({ jobId: 'j1', backupId: 'b-1' }))).rejects.toThrow(
      /No running game-server/
    );
  });

  it('SERVICE_DATA rsyncs and swaps the data dir with a safety copy', async () => {
    backups.findUnique.mockResolvedValue({
      id: 'b-1',
      type: 'SERVICE_DATA',
      status: 'COMPLETED',
      metadata: { resticSnapshotId: 'snap-1' },
    });
    services.findFirst.mockResolvedValue({
      ipAddress: '10.0.0.7',
      server: { provider: { credentials: { sshJumpHost: 'jump.example.com' } } },
    });

    await handleBackupRestore(job({ jobId: 'j1', backupId: 'b-1' }));

    const commands = execFileMock.mock.calls.map((c) => [c[0], c[1]]);
    const rsync = commands.find((c) => c[0] === 'rsync');
    expect(rsync[1]).toContain('deploy@10.0.0.7:/tmp/restore-b-1/');
    expect(rsync[1].join(' ')).toContain('ProxyCommand');

    const remoteCommands = commands.filter((c) => c[0] === 'ssh').map((c) => c[1][c[1].length - 1]);
    expect(remoteCommands[0]).toContain('systemctl --user stop game-server');
    expect(remoteCommands[1]).toContain('data.prev');
    expect(remoteCommands[1]).toContain("find $STAGE -type d -name data -path '*game-server*'");
    expect(remoteCommands[2]).toContain('systemctl --user start game-server');

    expect(loggerMock.info).toHaveBeenCalledWith(expect.stringContaining('data.prev'));
  });

  it('APEX restore requires confirmation flags and an apex target', async () => {
    backups.findUnique.mockResolvedValue({
      id: 'b-1',
      type: 'ORACLE_EXPDB',
      status: 'COMPLETED',
      metadata: { resticSnapshotId: 'snap-1' },
    });

    await expect(handleBackupRestore(job({ jobId: 'j1', backupId: 'b-1' }))).rejects.toThrow(
      /confirmServiceId/
    );
    await expect(
      handleBackupRestore(job({ jobId: 'j1', backupId: 'b-1', confirmServiceId: 'svc-1' }))
    ).rejects.toThrow(/overwrite/);

    services.findUnique.mockResolvedValue({ id: 'svc-1', catalogSlug: 'postgres' });
    await expect(
      handleBackupRestore(
        job({ jobId: 'j1', backupId: 'b-1', confirmServiceId: 'svc-1', overwrite: true })
      )
    ).rejects.toThrow(/not an APEX service/);
  });

  it('APEX restore uploads the tarball and runs the restore script', async () => {
    backups.findUnique.mockResolvedValue({
      id: 'b-1',
      type: 'APEX_EXPORT',
      status: 'COMPLETED',
      metadata: { resticSnapshotId: 'snap-1' },
    });
    services.findUnique.mockResolvedValue({ id: 'svc-apex', catalogSlug: 'apex' });
    apexCommonMock.resolveApexTargets.mockResolvedValue({ dbIp: '10.0.0.3' });
    fsMock.readdir.mockResolvedValue(['apex-export.tar.gz']);
    apexCommonMock.runOnDb.mockResolvedValue({ stdout: '' });

    await handleBackupRestore(
      job({ jobId: 'j1', backupId: 'b-1', confirmServiceId: 'svc-apex', overwrite: true })
    );

    expect(apexCommonMock.scpToDb).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('apex-export.tar.gz'),
      '/tmp/apex-export.tar.gz'
    );
    expect(apexCommonMock.uploadRuntimeScript).toHaveBeenCalledWith(
      expect.anything(),
      'db-restore.sh',
      '/tmp/db-restore.sh'
    );
    expect(apexCommonMock.runOnDb).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('sudo PDB_NAME=ORCLPDB1 /tmp/db-restore.sh'),
      { timeout: 1800000 }
    );
    expect(loggerMock.info).toHaveBeenCalledWith('APEX database restore completed.');
  });
});
