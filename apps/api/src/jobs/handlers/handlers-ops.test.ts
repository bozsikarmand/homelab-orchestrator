import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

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

vi.mock('../../repositories/job.js', () => ({ jobRepository: repoMockH(['update']) }));
vi.mock('../../repositories/server.js', () => ({
  serverRepository: repoMockH(['findUnique']),
}));
vi.mock('../../repositories/vmSnapshotSchedule.js', () => ({
  vmSnapshotScheduleRepository: repoMockH(['findFirst']),
}));

const execFileMock = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock, spawn: spawnMock }));

import { jobRepository } from '../../repositories/job.js';
import { serverRepository } from '../../repositories/server.js';
import { vmSnapshotScheduleRepository } from '../../repositories/vmSnapshotSchedule.js';
import { handleBackupKeyRotation } from './backup-key-rotation.js';
import { handleServerDiskCleanup } from './server-disk-cleanup.js';
import { handleVmSnapshot } from './vm-snapshot.js';

const jobs = jobRepository as any;
const servers = serverRepository as any;
const schedules = vmSnapshotScheduleRepository as any;

const job = (data: Record<string, unknown>): any => ({ data });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('handleServerDiskCleanup', () => {
  it('fails without a server IP', async () => {
    servers.findUnique.mockResolvedValue(null);
    await handleServerDiskCleanup(job({ jobId: 'j1', serverId: 'srv-9' }));
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', error: 'Server or IP not found' }),
      })
    );
  });

  it('runs the four cleanup commands over SSH', async () => {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', ipAddress: '10.0.0.2/24' });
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
        cb(null, { stdout: 'pruned', stderr: '' });
      }
    );

    await handleServerDiskCleanup(job({ jobId: 'j1', serverId: 'srv-1' }));

    const remoteCommands = execFileMock.mock.calls.map((c) => c[1][c[1].length - 1]);
    expect(remoteCommands).toHaveLength(4);
    expect(remoteCommands[0]).toContain('docker system prune');
    expect(remoteCommands[1]).toContain('journalctl --vacuum-time=7d');
    // CIDR stripped
    expect(execFileMock.mock.calls[0][1]).toContain('root@10.0.0.2');
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED', progress: 100 }),
      })
    );
  });
});

describe('handleVmSnapshot', () => {
  const server = {
    id: 'srv-1',
    ipAddress: '10.0.0.2',
    provider: { credentials: { endpoint: 'https://pve:8006' } },
  };

  it('fails when the schedule or provider is missing', async () => {
    schedules.findFirst.mockResolvedValue(null);
    await handleVmSnapshot(job({ jobId: 'j1', serverId: 'srv-1', vmId: 100 }));
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ error: 'Schedule not found' }) })
    );

    schedules.findFirst.mockResolvedValue({ retentionCount: 3 });
    servers.findUnique.mockResolvedValue({ ...server, provider: null });
    await handleVmSnapshot(job({ jobId: 'j1', serverId: 'srv-1', vmId: 100 }));
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ error: 'Provider not found' }) })
    );
  });

  it('rejects invalid VM IDs before touching SSH', async () => {
    schedules.findFirst.mockResolvedValue({ retentionCount: 3 });
    servers.findUnique.mockResolvedValue(server);

    await handleVmSnapshot(job({ jobId: 'j1', serverId: 'srv-1', vmId: -5 }));
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ error: 'Invalid VM ID' }) })
    );
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('snapshots and prunes snapshots beyond retention', async () => {
    schedules.findFirst.mockResolvedValue({ retentionCount: 2 });
    servers.findUnique.mockResolvedValue(server);
    execFileMock
      .mockImplementationOnce(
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
      )
      .mockImplementationOnce(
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
          cb(null, {
            stdout: ['current', 'homelab-a', 'homelab-b', 'homelab-c', 'homelab-d'].join('\n'),
            stderr: '',
          });
        }
      )
      .mockImplementation(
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

    await handleVmSnapshot(job({ jobId: 'j1', serverId: 'srv-1', vmId: 100 }));

    const [snapCmd, snapArgs] = execFileMock.mock.calls[0];
    expect(snapCmd).toBe('ssh');
    expect(snapArgs[snapArgs.length - 6]).toBe('qm');
    expect(snapArgs[snapArgs.length - 5]).toBe('snapshot');
    expect(snapArgs[snapArgs.length - 4]).toBe('100');
    expect(snapArgs[snapArgs.length - 3]).toMatch(/^homelab-\d{4}/);
    // host derived from the provider endpoint
    expect(snapArgs).toContain('root@pve');

    // retention=2 keeps the two newest homelab-* snapshots, deletes the rest
    const deleteCalls = execFileMock.mock.calls.slice(2);
    expect(deleteCalls.length).toBe(2);
    expect(deleteCalls[0][1][deleteCalls[0][1].length - 1]).toContain('homelab-a');

    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED', progress: 100 }),
      })
    );
  });
});

describe('handleBackupKeyRotation', () => {
  afterEach(() => {
    delete process.env.RESTIC_PASSWORD;
  });

  function primeSpawn(code: number | null, handlers: Record<string, (d: string) => void> = {}) {
    spawnMock.mockImplementation(() => {
      const child: any = {
        stdout: { on: (_e: string, cb: (d: string) => void) => handlers.stdout && undefined },
        stderr: { on: vi.fn() },
        stdin: { write: vi.fn(), end: vi.fn() },
        on: (event: string, cb: (arg?: unknown) => void) => {
          if (event === 'close') setImmediate(() => cb(code));
        },
      };
      // simpler: emit captured stdout data immediately
      if (handlers.stdout) child.stdout.on = () => handlers.stdout!('done');
      return child;
    });
  }

  it('fails the job without RESTIC_PASSWORD', async () => {
    delete process.env.RESTIC_PASSWORD;
    await handleBackupKeyRotation(job({ jobId: 'j1', newPassword: 'x'.repeat(16) }));
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'FAILED',
          error: expect.stringContaining('RESTIC_PASSWORD'),
        }),
      })
    );
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('pipes the new password twice and completes on exit 0', async () => {
    process.env.RESTIC_PASSWORD = 'old-pw';
    const stdin = { write: vi.fn(), end: vi.fn() };
    spawnMock.mockImplementation(() => ({
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      stdin,
      on: (event: string, cb: (arg?: unknown) => void) => {
        if (event === 'close') setImmediate(() => cb(0));
      },
    }));

    await handleBackupKeyRotation(job({ jobId: 'j1', newPassword: 'new-pw-123' }));

    expect(spawnMock).toHaveBeenCalledWith(
      'restic',
      ['key', 'passwd'],
      expect.objectContaining({
        env: expect.objectContaining({ RESTIC_PASSWORD: 'old-pw' }),
        timeout: 300000,
      })
    );
    expect(stdin.write).toHaveBeenCalledWith('new-pw-123\nnew-pw-123\n');
    expect(stdin.end).toHaveBeenCalled();
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED', progress: 100 }),
      })
    );
  });

  it('fails the job when restic exits non-zero', async () => {
    process.env.RESTIC_PASSWORD = 'old-pw';
    spawnMock.mockImplementation(() => {
      const stderr = { on: (_e: string, cb: (d: string) => void) => cb('wrong password') };
      return {
        stdout: { on: vi.fn() },
        stderr,
        stdin: { write: vi.fn(), end: vi.fn() },
        on: (event: string, cb: (arg?: unknown) => void) => {
          if (event === 'close') setImmediate(() => cb(1));
        },
      };
    });

    await handleBackupKeyRotation(job({ jobId: 'j1', newPassword: 'new-pw-123' }));

    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'FAILED',
          error: expect.stringContaining('exited with 1'),
        }),
      })
    );
  });
});
