import { EventEmitter } from 'events';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const fsMock = vi.hoisted(() => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  readdir: vi.fn(),
  copyFile: vi.fn().mockResolvedValue(undefined),
  readlink: vi.fn(),
  symlink: vi.fn().mockResolvedValue(undefined),
  stat: vi.fn(),
  unlink: vi.fn().mockResolvedValue(undefined),
  access: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn(),
  writeFile: vi.fn().mockResolvedValue(undefined),
  mkdtemp: vi.fn().mockResolvedValue('/tmp/apex-backup-svc-1-xxx'),
}));

vi.mock('fs/promises', () => ({
  ...fsMock,
  default: fsMock,
  // named re-exports used by backup-service via `import { readdir, stat, unlink }`
  readdir: fsMock.readdir,
  stat: fsMock.stat,
  unlink: fsMock.unlink,
  readFile: fsMock.readFile,
  writeFile: fsMock.writeFile,
  mkdir: fsMock.mkdir,
  access: fsMock.access,
  rm: fsMock.rm,
  copyFile: fsMock.copyFile,
  readlink: fsMock.readlink,
  symlink: fsMock.symlink,
}));

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('../../repositories/backup.js', () => ({
  backupRepository: {
    findMany: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../../repositories/backupSchedule.js', () => ({
  backupScheduleRepository: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
  },
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
}));

const apexCommonMock = vi.hoisted(() => ({
  resolveApexTargets: vi.fn(),
  runOnDb: vi.fn(),
  scpToDb: vi.fn(),
  uploadRuntimeScript: vi.fn(),
  getApexPdbName: vi.fn(() => 'ORCLPDB1'),
}));
vi.mock('../apex/common.js', () => apexCommonMock);

vi.mock('../../repositories/provider.js', () => ({
  providerRepository: { findFirst: vi.fn() },
}));

vi.mock('../../providers/registry.js', () => ({
  createProvider: vi.fn(),
}));

const getBaoClientMock = vi.hoisted(() => vi.fn());
vi.mock('../openbao-factory.js', () => ({
  getOpenBaoClient: getBaoClientMock,
}));

const sshInstances: any[] = [];
vi.mock('ssh2', () => ({
  Client: vi.fn(function () {
    const instance: any = {
      handlers: {} as Record<string, (...args: any[]) => void>,
      connectOpts: null,
      end: vi.fn(),
      on(ev: string, cb: (...args: any[]) => void) {
        instance.handlers[ev] = cb;
        return instance;
      },
      emit(ev: string, ...args: any[]) {
        instance.handlers[ev]?.(...args);
      },
      connect(opts: unknown) {
        instance.connectOpts = opts;
        queueMicrotask(() => instance.emit('ready'));
      },
      forwardOut: vi.fn(
        (
          _a: string,
          _b: number,
          _c: string,
          _d: number,
          cb: (e: Error | null, s?: unknown) => void
        ) => {
          queueMicrotask(() => cb(null, { fake: 'sock' }));
        }
      ),
      exec: vi.fn((cmd: string, cb: (e: Error | null, stream: unknown) => void) => {
        const stream: any = new EventEmitter();
        stream.stderr = { on: vi.fn() };
        instance.execCalls = instance.execCalls || [];
        instance.execCalls.push(cmd);
        queueMicrotask(() => {
          cb(null, stream);
          stream.emit('data', Buffer.from('tar-gz-bytes'));
          stream.emit('close');
        });
      }),
    };
    sshInstances.push(instance);
    return instance;
  }),
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, readFileSync: vi.fn().mockReturnValue(Buffer.from('key')) };
});

import { execFile } from 'child_process';
import { backupRepository } from '../../repositories/backup.js';
import { backupScheduleRepository } from '../../repositories/backupSchedule.js';
import { serviceRepository } from '../../repositories/service.js';
import { providerRepository } from '../../repositories/provider.js';
import { createProvider } from '../../providers/registry.js';
import { runOnDb, uploadRuntimeScript, resolveApexTargets } from '../apex/common.js';
import { restic, ensureRepo, RESTIC_REPO } from './restic.js';
import { copyDir, dirSize, extractSnapshotId } from './utils.js';
import { BackupService } from './backup-service.js';

const execFileMock = execFile as unknown as ReturnType<typeof vi.fn>;
const findBackups = backupRepository.findMany as unknown as ReturnType<typeof vi.fn>;
const updateBackup = backupRepository.update as unknown as ReturnType<typeof vi.fn>;
const findSchedules = backupScheduleRepository.findMany as unknown as ReturnType<typeof vi.fn>;
const findSchedule = backupScheduleRepository.findFirst as unknown as ReturnType<typeof vi.fn>;

function makeLogger() {
  return {
    info: vi.fn().mockResolvedValue(undefined),
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
    progress: vi.fn().mockResolvedValue(undefined),
  };
}

/** Dispatch restic invocations by subcommand. */
function primeRestic(handlers: Record<string, (args: string[]) => string>) {
  execFileMock.mockImplementation(
    (cmd: string, args: string[], _o: unknown, cb: (e: Error | null, v: unknown) => void) => {
      if (cmd !== 'restic') return cb(new Error(`unexpected ${cmd}`));
      const sub = args[0];
      const out = handlers[sub]?.(args) ?? '';
      cb(null, { stdout: out, stderr: '' });
    }
  );
}

describe('restic wrapper', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RESTIC_PASSWORD = 'pw';
  });

  afterEach(() => {
    delete process.env.RESTIC_PASSWORD;
  });

  it('requires RESTIC_PASSWORD', async () => {
    delete process.env.RESTIC_PASSWORD;
    await expect(restic(['snapshots'])).rejects.toThrow(/RESTIC_PASSWORD/);
  });

  it('runs commands against the configured repo with the password env', async () => {
    primeRestic({ snapshots: () => '[]' });
    await restic(['snapshots', '--json']);
    const [, , opts] = execFileMock.mock.calls[0];
    expect(opts.env.RESTIC_REPOSITORY).toBe(RESTIC_REPO);
    expect(opts.env.RESTIC_PASSWORD).toBe('pw');
    expect(opts.timeout).toBe(300000);
  });

  it('ensureRepo is a no-op when snapshots succeed', async () => {
    primeRestic({ snapshots: () => '[]' });
    await expect(ensureRepo()).resolves.toBeUndefined();
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });

  it('ensureRepo initializes a missing repository', async () => {
    primeRestic({
      snapshots: () => {
        throw Object.assign(new Error('failed'), { stderr: 'Is there a repository at …' });
      },
      init: () => 'initialized',
    });
    // rethrow on first call only
    execFileMock.mockImplementationOnce(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) =>
        cb(Object.assign(new Error('failed'), { stderr: 'Is there a repository at …' }))
    );
    await expect(ensureRepo()).resolves.toBeUndefined();
    const lastArgs = execFileMock.mock.calls[1][1];
    expect(lastArgs[0]).toBe('init');
  });

  it('ensureRepo refuses to init over a wrong-password repo', async () => {
    execFileMock.mockImplementation(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) =>
        cb(Object.assign(new Error('failed'), { stderr: 'ciphertext verification failed' }))
    );
    await expect(ensureRepo()).rejects.toThrow(/password is wrong/);
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });
});

describe('backup utils', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('copyDir mirrors files, directories and symlinks', async () => {
    fsMock.readdir
      .mockResolvedValueOnce([
        { name: 'sub', isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false },
        {
          name: 'f.txt',
          isDirectory: () => false,
          isFile: () => true,
          isSymbolicLink: () => false,
        },
        { name: 'link', isDirectory: () => false, isFile: () => false, isSymbolicLink: () => true },
      ])
      .mockResolvedValueOnce([]);
    fsMock.readlink.mockResolvedValue('/target');

    await copyDir('/src', '/dst');

    expect(fsMock.mkdir).toHaveBeenCalledWith('/dst', { recursive: true });
    expect(fsMock.copyFile).toHaveBeenCalledWith('/src/f.txt', '/dst/f.txt');
    expect(fsMock.symlink).toHaveBeenCalledWith('/target', '/dst/link');
  });

  it('dirSize sums file sizes recursively', async () => {
    fsMock.readdir
      .mockResolvedValueOnce([
        { name: 'sub', isDirectory: () => true, isFile: () => false },
        { name: 'a', isDirectory: () => false, isFile: () => true },
      ])
      .mockResolvedValueOnce([{ name: 'b', isDirectory: () => false, isFile: () => true }]);
    fsMock.stat.mockResolvedValueOnce({ size: 10 }).mockResolvedValueOnce({ size: 32 });

    await expect(dirSize('/data')).resolves.toBe(BigInt(42));
  });

  it('extractSnapshotId finds the last JSON line with a snapshot_id', () => {
    expect(extractSnapshotId('{"message":"scan"}\n{"snapshot_id":"snap123"}\nnot json\n')).toBe(
      'snap123'
    );
    expect(extractSnapshotId('garbage')).toBe('unknown');
  });
});

describe('BackupService (restic-backed paths)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RESTIC_PASSWORD = 'pw';
  });

  afterEach(() => {
    delete process.env.RESTIC_PASSWORD;
  });

  const service = new BackupService();

  it('backupTfState snapshots the workspace with tags and reports the size', async () => {
    primeRestic({
      snapshots: () => '[]',
      backup: () => '{"message":"ok"}\n{"snapshot_id":"snap-tf"}\n',
      stats: () => '{"total_size": 12345}',
    });

    const result = await service.backupTfState(makeLogger());

    const backupCall = execFileMock.mock.calls.find((c) => c[1][0] === 'backup');
    expect(backupCall[1]).toEqual(
      expect.arrayContaining(['backup', '--tag', 'tf-state', '--json'])
    );
    expect(backupCall[1].join(' ')).toMatch(/ts:\d{4}-/);
    expect(result).toEqual({
      snapshotId: 'snap-tf',
      storagePath: 'restic:snap-tf',
      sizeBytes: BigInt(12345),
    });
  });

  it('backupTfState fails clearly when the workspace dir is missing', async () => {
    primeRestic({ snapshots: () => '[]' });
    fsMock.access.mockRejectedValueOnce(new Error('ENOENT'));
    await expect(service.backupTfState(makeLogger())).rejects.toThrow(
      /Terraform workspace directory not found/
    );
  });

  it('restore and check run the matching restic subcommands', async () => {
    primeRestic({ restore: () => '', check: () => '' });
    const logger = makeLogger();

    await service.restore('snap-1', '/tmp/restore', logger);
    await service.check('snap-1', logger, 25);

    const restoreCall = execFileMock.mock.calls.find((c) => c[1][0] === 'restore');
    expect(restoreCall[1]).toEqual(['restore', 'snap-1', '--target', '/tmp/restore']);
    const checkCall = execFileMock.mock.calls.find((c) => c[1][0] === 'check');
    expect(checkCall[1]).toEqual(['check', '--read-data-subset', '25%', 'snap-1']);
    expect(checkCall[2].timeout).toBe(3600000);
  });

  it('listSnapshots filters by tag and tolerates broken JSON', async () => {
    primeRestic({ snapshots: (args) => (args.includes('--tag') ? '[{"id":"1"}]' : 'oops') });
    await expect(service.listSnapshots('tf-state')).resolves.toEqual([{ id: '1' }]);
    await expect(service.listSnapshots()).resolves.toEqual([]);
  });

  it('cleanupWalArchive prunes files older than the retention window', async () => {
    process.env.WAL_ARCHIVE_DIR = '/wal';
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    fsMock.readdir.mockResolvedValueOnce([
      { name: 'old', isDirectory: () => false },
      { name: 'fresh', isDirectory: () => false },
    ]);
    fsMock.stat
      .mockResolvedValueOnce({ size: 100, mtime: old })
      .mockResolvedValueOnce({ size: 50, mtime: new Date() });

    const result = await service.cleanupWalArchive(makeLogger());

    expect(fsMock.unlink).toHaveBeenCalledTimes(1);
    expect(fsMock.unlink).toHaveBeenCalledWith('/wal/old');
    expect(result).toEqual({ scanned: 2, removed: 1, bytesFreed: BigInt(100) });
    delete process.env.WAL_ARCHIVE_DIR;
  });

  it('cleanupWalArchive warns and returns zeros when the archive is missing', async () => {
    fsMock.readdir.mockRejectedValueOnce(new Error('ENOENT'));
    const logger = makeLogger();
    const result = await service.cleanupWalArchive(logger);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('WAL archive cleanup skipped')
    );
    expect(result).toEqual({ scanned: 0, removed: 0, bytesFreed: BigInt(0) });
  });

  it('cleanupExpired marks records, prunes restic with schedule retention and skips absent VM schedules', async () => {
    findBackups
      .mockResolvedValueOnce([{ id: 'b1' }, { id: 'b2' }]) // expired records
      .mockResolvedValueOnce([]); // old VM snapshots
    findSchedules.mockResolvedValue([{ retentionDays: 30 }, { retentionDays: 14 }]);
    findSchedule.mockResolvedValue(null);
    primeRestic({ forget: () => '' });
    const logger = makeLogger();

    const cleaned = await service.cleanupExpired(logger);

    expect(cleaned).toBe(2);
    expect(updateBackup).toHaveBeenCalledWith({
      where: { id: 'b1' },
      data: { status: 'EXPIRED' },
    });
    const forgetCall = execFileMock.mock.calls.find((c) => c[1][0] === 'forget');
    expect(forgetCall[1]).toEqual(['forget', '--keep-within', '30d', '--prune']);
  });
});

describe('BackupService database and VM paths', () => {
  const service = new BackupService();
  const logger = () => ({
    info: vi.fn().mockResolvedValue(undefined),
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
    progress: vi.fn().mockResolvedValue(undefined),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RESTIC_PASSWORD = 'pw';
    process.env.DATABASE_URL = 'postgres://u:p@db:5432/orchestrator';
  });

  afterEach(() => {
    delete process.env.RESTIC_PASSWORD;
    delete process.env.DATABASE_URL;
  });

  function primeExec(handlers: Record<string, (args: string[]) => string>) {
    execFileMock.mockImplementation(
      (cmd: string, args: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) => {
        if (cmd === 'pg_dump') return cb(null, { stdout: '', stderr: '' });
        if (cmd === 'ssh') return cb(null, { stdout: Buffer.from('gz-bytes'), stderr: '' });
        if (cmd !== 'restic') return cb(new Error(`unexpected ${cmd}`));
        const out = handlers[args[0]]?.(args) ?? '';
        cb(null, { stdout: out, stderr: '' });
      }
    );
  }

  function primeOpenBaoService() {
    (serviceRepository as any).findFirst.mockResolvedValue({
      ipAddress: '10.0.0.2',
      server: { provider: { credentials: { sshJumpHost: 'jump.example.com' } } },
    });
  }

  it('backupPostgres requires DATABASE_URL and dumps via pg_dump', async () => {
    delete process.env.DATABASE_URL;
    await expect(service.backupPostgres(logger())).rejects.toThrow(/DATABASE_URL/);
    process.env.DATABASE_URL = 'postgres://u:p@db:5432/orchestrator';

    fsMock.stat.mockResolvedValue({ size: 4096 });
    primeExec({
      snapshots: () => '[]',
      backup: () => '{"snapshot_id":"snap-pg"}',
    });

    const result = await service.backupPostgres(logger());

    expect(result).toEqual({
      snapshotId: 'snap-pg',
      storagePath: 'restic:snap-pg',
      sizeBytes: BigInt(4096),
    });
    // pg_dump received the connection URL and the tmp output file
    const dumpCall = execFileMock.mock.calls.find((c) => c[0] === 'pg_dump');
    expect(dumpCall[1][0]).toBe('postgres://u:p@db:5432/orchestrator');
    expect(dumpCall[1]).toContain('-Fc');
    // tmp dir cleaned up
    expect(fsMock.rm).toHaveBeenCalledWith(expect.stringContaining('pg-backup-'), {
      recursive: true,
      force: true,
    });
  });

  it('backupOpenBao prefers the raft snapshot API', async () => {
    getBaoClientMock.mockResolvedValue({
      request: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]).buffer),
    });
    fsMock.stat.mockResolvedValue({ size: 3 });
    primeExec({
      snapshots: () => '[]',
      backup: () => '{"snapshot_id":"snap-bao"}',
    });

    const result = await service.backupOpenBao(logger());

    expect(result.snapshotId).toBe('snap-bao');
    expect(fsMock.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('openbao-snapshot.gz'),
      expect.any(Buffer)
    );
  });

  it('backupOpenBao falls back to SSH when the API fails', async () => {
    const request = vi.fn().mockRejectedValue(new Error('raft not enabled'));
    getBaoClientMock.mockResolvedValue({ request });
    primeOpenBaoService();
    fsMock.stat.mockResolvedValue({ size: 10 });
    primeExec({
      snapshots: () => '[]',
      backup: () => '{"snapshot_id":"snap-bao-ssh"}',
    });

    const log = logger();
    const result = await service.backupOpenBao(log);

    expect(result.snapshotId).toBe('snap-bao-ssh');
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('raft not enabled'));
    // SSH tar stream written to the snapshot file
    expect(fsMock.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('openbao-snapshot.gz'),
      expect.any(Buffer)
    );
  });

  it('backupOpenBao uses SSH directly when no client is available', async () => {
    getBaoClientMock.mockResolvedValue(null);
    primeOpenBaoService();
    fsMock.stat.mockResolvedValue({ size: 5 });
    primeExec({
      snapshots: () => '[]',
      backup: () => '{"snapshot_id":"snap-ssh"}',
    });

    const result = await service.backupOpenBao(logger());
    expect(result.snapshotId).toBe('snap-ssh');
  });

  it('backupVmSnapshots snapshots discovered VMs and tolerates failures', async () => {
    (serviceRepository as any).findMany.mockResolvedValue([{ vmId: 100 }, { vmId: 105 }]);
    (providerRepository as any).findFirst.mockResolvedValue({
      type: 'PROXMOX',
      credentials: {},
    });
    const createSnapshot = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('vm locked'));
    const disconnect = vi.fn();
    (createProvider as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      createSnapshot,
      disconnect,
    });

    const log = logger();
    const result = await service.backupVmSnapshots(log);

    expect(createSnapshot.mock.calls.map((c) => c[0])).toEqual(['100', '105']);
    expect(createSnapshot.mock.calls[0][1]).toMatch(/^backup-\d{4}-\d{2}-\d{2}\d{5,6}$/);
    expect(result.vmSnapshots).toEqual([
      { vmId: 100, snapshotName: expect.stringMatching(/^backup-/) },
    ]);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('vm locked'));
    expect(disconnect).toHaveBeenCalled();
  });

  it('backupVmSnapshots guards empty VM lists and missing providers', async () => {
    (serviceRepository as any).findMany.mockResolvedValue([]);
    await expect(service.backupVmSnapshots(logger())).rejects.toThrow(/No VMs/);

    (serviceRepository as any).findMany.mockResolvedValue([{ vmId: 100 }]);
    (providerRepository as any).findFirst.mockResolvedValue(null);
    await expect(service.backupVmSnapshots(logger())).rejects.toThrow(/No connected Proxmox/);
  });
});

describe('BackupService.oracleApex', () => {
  const service = new BackupService();
  const logger = () => ({
    info: vi.fn().mockResolvedValue(undefined),
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
    progress: vi.fn().mockResolvedValue(undefined),
  });

  const apexService = {
    id: 'svc-apex',
    catalogSlug: 'apex',
    config: { workspace_name: 'DEV', install_nexus_schema: true, install_custom_app: true },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RESTIC_PASSWORD = 'pw';
    resolveApexTargets.mockResolvedValue({ dbIp: '10.0.0.3', scpArgs: ['-i', '/key'] });
    runOnDb.mockImplementation(async (_t: unknown, cmd: string) => {
      if (cmd.startsWith('ls -td')) return { stdout: '/tmp/apex_export_123\n' };
      return { stdout: '' };
    });
    uploadRuntimeScript.mockResolvedValue(undefined);
    fsMock.stat.mockResolvedValue({ size: 2048 });
    execFileMock.mockImplementation(
      (cmd: string, args: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) => {
        if (cmd === 'scp') return cb(null, { stdout: '', stderr: '' });
        if (cmd !== 'restic') return cb(new Error(`unexpected ${cmd}`));
        cb(null, { stdout: '{"snapshot_id":"snap-apex"}', stderr: '' });
      }
    );
  });

  afterEach(() => {
    delete process.env.RESTIC_PASSWORD;
  });

  it('requires an existing APEX service', async () => {
    serviceRepository.findUnique.mockResolvedValueOnce(null);
    await expect(service.backupOracleApex(logger(), { serviceId: 'svc-9' })).rejects.toThrow(
      /Service not found/
    );

    serviceRepository.findUnique.mockResolvedValue({ id: 'svc-1', catalogSlug: 'postgres' });
    await expect(service.backupOracleApex(logger(), { serviceId: 'svc-1' })).rejects.toThrow(
      /not an APEX service/
    );
  });

  it('runs expdp with config-derived schemas plus the APEX app export', async () => {
    serviceRepository.findUnique.mockResolvedValue(apexService);
    execFileMock.mockImplementationOnce(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) =>
        cb(null, { stdout: '[]', stderr: '' }) // ensureRepo snapshots probe
    );

    const result = await service.backupOracleApex(logger(), { serviceId: 'svc-apex' });

    expect(result).toEqual({
      snapshotId: 'snap-apex',
      storagePath: 'restic:snap-apex',
      sizeBytes: BigInt(2048),
    });

    const commands = runOnDb.mock.calls.map((c) => c[1]);
    const expdp = commands.find((c: string) => c.includes('db-backup-expdp.sh'));
    expect(expdp).toBeDefined();
    // CENTRAL + DEV + nexus + custom app schemas
    expect(expdp).toContain('CENTRAL');
    expect(expdp).toContain('DEV');
    expect(expdp).toContain('NXS');
    expect(expdp).toContain('PORTFOLIO');

    const apexExport = commands.find((c: string) => c.includes('apex-export.sh'));
    expect(apexExport).toBe('WORKSPACE=DEV /tmp/apex-export.sh 100 101 102 103 104 105');

    // tarball + scp download + restic tags
    expect(commands.some((c: string) => c.startsWith('tar -czf'))).toBe(true);
    const scpCall = execFileMock.mock.calls.find((c) => c[0] === 'scp');
    expect(scpCall[1][scpCall[1].length - 2]).toMatch(
      /^deploy@10\.0\.0\.3:\/tmp\/oracle-apex-backup-.+\.tar\.gz$/
    );
    const resticCalls = execFileMock.mock.calls.filter((c) => c[0] === 'restic');
    const backupCall = resticCalls[resticCalls.length - 1];
    expect(backupCall[1].join(' ')).toContain('--tag oracle-apex');
    expect(backupCall[1].join(' ')).toContain('--tag svc:svc-apex');

    // remote cleanup
    expect(commands.some((c: string) => c.startsWith('rm -rf /tmp/orchestrator-backup-'))).toBe(
      true
    );
  });

  it('supports the rman method', async () => {
    serviceRepository.findUnique.mockResolvedValue(apexService);
    execFileMock.mockImplementationOnce(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) =>
        cb(null, { stdout: '[]', stderr: '' })
    );

    await service.backupOracleApex(logger(), { serviceId: 'svc-apex', method: 'rman' });

    const rman = runOnDb.mock.calls.map((c) => c[1]).find((c: string) => c.includes('rman'));
    expect(rman).toContain('sudo /tmp/db-backup-rman.sh');
  });
});

describe('BackupService.serviceData', () => {
  const service = new BackupService();
  const logger = () => ({
    info: vi.fn().mockResolvedValue(undefined),
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
    progress: vi.fn().mockResolvedValue(undefined),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    sshInstances.length = 0;
    process.env.RESTIC_PASSWORD = 'pw';
    serviceRepository.findMany.mockResolvedValue([
      {
        id: 'svc-mc',
        name: 'minecraft',
        catalogSlug: 'game-server',
        ipAddress: '10.0.0.9',
        server: { provider: { credentials: {} } },
      },
    ]);
    fsMock.mkdtemp.mockResolvedValue('/tmp/service-backup-xxx');
    fsMock.writeFile.mockResolvedValue(undefined);
    execFileMock.mockImplementation(
      (cmd: string, args: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) => {
        if (cmd !== 'restic') return cb(new Error(`unexpected ${cmd}`));
        cb(null, { stdout: '{"snapshot_id":"snap-svc"}', stderr: '' });
      }
    );
  });

  afterEach(() => {
    delete process.env.RESTIC_PASSWORD;
  });

  it('throws when no services match', async () => {
    serviceRepository.findMany.mockResolvedValue([]);
    await expect(service.backupServiceData(logger())).rejects.toThrow(/No services/);
  });

  it('game servers: pauses auto-save and excludes regeneratable data', async () => {
    const result = await service.backupServiceData(logger());

    const client = sshInstances[0];
    expect(client.connectOpts).toEqual(
      expect.objectContaining({ host: '10.0.0.9', username: 'deploy' })
    );
    const cmd = client.execCalls[0];
    expect(cmd).toContain('save-all flush');
    expect(cmd).toContain('save-off');
    expect(cmd).toContain('save-on');
    expect(cmd).toContain('tar czf -');
    expect(cmd).toContain('--exclude=./bluemap');
    expect(cmd).toContain('--exclude=./crash-reports');
    expect(cmd).toContain('-C /opt/game-server/data');

    // archive bytes streamed into a local file, then restic
    expect(fsMock.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('game-server-svc-mc.tar.gz'),
      Buffer.from('tar-gz-bytes')
    );
    const resticCalls = execFileMock.mock.calls.filter((c) => c[0] === 'restic');
    const resticCall = resticCalls[resticCalls.length - 1];
    expect(resticCall[1].join(' ')).toContain('--tag service-data');
    expect(result).toEqual({
      snapshotId: 'snap-svc',
      storagePath: 'restic:///data/backups/restic/service-data',
      sizeBytes: BigInt('tar-gz-bytes'.length),
    });
    // tmp cleanup
    expect(fsMock.rm).toHaveBeenCalledWith(expect.stringContaining('service-backup-'), {
      recursive: true,
      force: true,
    });
  });

  it('tunnels through the bastion when a jump host is configured', async () => {
    serviceRepository.findMany.mockResolvedValue([
      {
        id: 'svc-app',
        name: 'app',
        catalogSlug: 'custom-app',
        ipAddress: '10.0.0.5',
        server: {
          provider: { credentials: { sshJumpHost: 'root@jump.example.com', sshUsername: 'ops' } },
        },
      },
    ]);

    await service.backupServiceData(logger());

    // targetClient is constructed before the bastion
    const [target, bastion] = sshInstances;
    expect(bastion.connectOpts).toEqual(
      expect.objectContaining({ host: 'jump.example.com', username: 'ops' })
    );
    // inner client connects over the forwarded sock
    expect(target.connectOpts.sock).toEqual({ fake: 'sock' });
    expect(target.connectOpts.host).toBeUndefined();
    const cmd = target.execCalls[0];
    // non-game services skip the rcon dance and the game excludes
    expect(cmd).not.toContain('save-all');
    expect(cmd).toContain('-C /opt/service-data');
  });
});
