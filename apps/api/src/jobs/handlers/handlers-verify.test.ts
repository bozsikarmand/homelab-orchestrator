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
  backupRepository: repoMockH(['findUnique', 'findFirst', 'update']),
}));

const backupServiceMock = vi.hoisted(() => ({
  restore: vi.fn(),
  check: vi.fn(),
}));
vi.mock('../../services/backup.js', () => ({
  BackupService: class {
    restore = backupServiceMock.restore;
    check = backupServiceMock.check;
  },
}));

vi.mock('fs/promises', () => ({
  readFile: vi.fn().mockResolvedValue(Buffer.from('dump-bytes')),
}));

const execFileMock = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock, spawn: spawnMock }));

import { backupRepository } from '../../repositories/backup.js';
import { handleBackupVerify } from './backup-verify.js';

const backups = backupRepository as any;

const job = (data: Record<string, unknown>): any => ({ data });

function primeExec(handlers: Record<string, (args: string[]) => string>) {
  execFileMock.mockImplementation(
    (
      cmd: string,
      args: string[],
      oOrCb: unknown,
      maybeCb?: (e: Error | null, v?: unknown) => void
    ) => {
      const cb = (typeof oOrCb === 'function' ? oOrCb : maybeCb) as (
        e: Error | null,
        v?: unknown
      ) => void;
      if (cmd === 'docker' && args[0] === 'rm') return cb(null, { stdout: '', stderr: '' });
      const out = handlers[cmd]?.(args) ?? '';
      cb(null, { stdout: out, stderr: '' });
    }
  );
}

function primeSpawn(code: number | null) {
  spawnMock.mockImplementation(() => ({
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    stdin: { write: vi.fn(), end: vi.fn() },
    on: (event: string, cb: (arg?: unknown) => void) => {
      if (event === 'close') setImmediate(() => cb(code));
    },
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('handleBackupVerify', () => {
  it('validates explicit and scheduled backup selection', async () => {
    backups.findUnique.mockResolvedValue(null);
    await expect(handleBackupVerify(job({ jobId: 'j1', backupId: 'b-9' }))).rejects.toThrow(
      /Backup not found/
    );

    backups.findUnique.mockResolvedValue({ id: 'b-1', status: 'RUNNING', type: 'TF_STATE' });
    await expect(handleBackupVerify(job({ jobId: 'j1', backupId: 'b-1' }))).rejects.toThrow(
      /expected COMPLETED/
    );

    backups.findFirst.mockResolvedValue(null);
    await expect(handleBackupVerify(job({ jobId: 'j1' }))).rejects.toThrow(
      /No completed backup available/
    );

    backups.findFirst.mockResolvedValue({
      id: 'b-2',
      status: 'COMPLETED',
      type: 'TF_STATE',
      metadata: { resticSnapshotId: 'snap-2' },
    });
    backupServiceMock.check.mockResolvedValue(undefined);

    await handleBackupVerify(job({ jobId: 'j1' }));

    expect(loggerMock.info).toHaveBeenCalledWith(expect.stringContaining('selected backup b-2'));
    expect(backupServiceMock.check).toHaveBeenCalled();
  });

  it('verifies postgres dumps in a throwaway container', async () => {
    backups.findUnique.mockResolvedValue({
      id: 'b-1',
      status: 'COMPLETED',
      type: 'POSTGRES_DUMP',
      metadata: { resticSnapshotId: 'snap-1' },
    });
    backupServiceMock.restore.mockResolvedValue(undefined);
    primeExec({
      find: () => '/tmp/verify-b-1/orchestrator.dump\n',
      docker: () => '',
    });
    primeSpawn(0);

    await handleBackupVerify(job({ jobId: 'j1', backupId: 'b-1' }));

    const dockerCalls = execFileMock.mock.calls.filter((c) => c[0] === 'docker');
    const subCommands = dockerCalls.map((c) => c[1][0]);
    expect(subCommands).toContain('run');
    expect(subCommands).toContain('exec');
    expect(subCommands).toContain('rm'); // cleanup always runs

    const restoreCall = spawnMock.mock.calls[0];
    expect(restoreCall[0]).toBe('docker');
    expect(restoreCall[1]).toContain('pg_restore');

    expect(backups.update).toHaveBeenCalledWith({
      where: { id: 'b-1' },
      data: expect.objectContaining({ verificationStatus: 'OK', error: null }),
    });
    expect(loggerMock.info).toHaveBeenCalledWith('Smoke test query succeeded');
  });

  it('fails verification when no dump file exists in the snapshot', async () => {
    backups.findUnique.mockResolvedValue({
      id: 'b-1',
      status: 'COMPLETED',
      type: 'POSTGRES_DUMP',
      metadata: { resticSnapshotId: 'snap-1' },
    });
    backupServiceMock.restore.mockResolvedValue(undefined);
    primeExec({ find: () => '' });
    primeSpawn(0);

    await expect(handleBackupVerify(job({ jobId: 'j1', backupId: 'b-1' }))).rejects.toThrow(
      /No PostgreSQL dump file/
    );

    expect(backups.update).toHaveBeenCalledWith({
      where: { id: 'b-1' },
      data: expect.objectContaining({ verificationStatus: 'FAILED' }),
    });
  });

  it('still removes the container when pg_restore fails', async () => {
    backups.findUnique.mockResolvedValue({
      id: 'b-1',
      status: 'COMPLETED',
      type: 'POSTGRES_DUMP',
      metadata: { resticSnapshotId: 'snap-1' },
    });
    backupServiceMock.restore.mockResolvedValue(undefined);
    primeExec({
      find: () => '/tmp/verify-b-1/dump.dump\n',
      docker: () => '',
    });
    primeSpawn(1); // pg_restore exits 1

    await expect(handleBackupVerify(job({ jobId: 'j1', backupId: 'b-1' }))).rejects.toThrow(
      /code 1/
    );

    const rmCall = execFileMock.mock.calls.find((c) => c[0] === 'docker' && c[1][0] === 'rm');
    expect(rmCall).toBeDefined();
  });

  it.each(['TF_STATE', 'OPENBAO_SNAPSHOT'])(
    'verifies %s via the restic check path',
    async (type) => {
      backups.findUnique.mockResolvedValue({
        id: 'b-1',
        status: 'COMPLETED',
        type,
        metadata: { resticSnapshotId: 'snap-1' },
      });
      backupServiceMock.check.mockResolvedValue(undefined);

      await handleBackupVerify(job({ jobId: 'j1', backupId: 'b-1' }));

      expect(backupServiceMock.check).toHaveBeenCalledWith('snap-1', expect.anything());
      expect(backups.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ verificationStatus: 'OK' }),
        })
      );
    }
  );

  it('treats VM snapshots as trivially verified', async () => {
    backups.findUnique.mockResolvedValue({
      id: 'b-1',
      status: 'COMPLETED',
      type: 'VM_SNAPSHOT',
      metadata: {},
    });

    await handleBackupVerify(job({ jobId: 'j1', backupId: 'b-1' }));

    expect(loggerMock.info).toHaveBeenCalledWith('VM snapshot verification not yet implemented');
    expect(backups.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ verificationStatus: 'OK' }),
      })
    );
  });
});
