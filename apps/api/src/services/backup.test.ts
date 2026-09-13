import { vi, describe, it, expect, beforeEach } from 'vitest';

// Queue-based execFile mock. Node's execFile ships util.promisify.custom,
// which resolves with { stdout, stderr } — mirror that shape so the module's
// `const { stdout } = await execFileAsync(...)` works.
const execQueue: Array<{ stdout?: string; stderr?: string; err?: Error }> = [];

vi.mock('child_process', () => ({
  execFile: vi.fn(
    (
      _cmd: string,
      _args: string[],
      _opts: unknown,
      cb: (err: unknown, result?: { stdout: string; stderr: string }) => void
    ) => {
      const next = execQueue.shift() ?? { stdout: '' };
      if (next.err) cb(next.err);
      else cb(null, { stdout: next.stdout ?? '', stderr: next.stderr ?? '' });
    }
  ),
}));

vi.mock('fs/promises', () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  stat: vi.fn().mockResolvedValue({ size: 1234 }),
  rm: vi.fn().mockResolvedValue(undefined),
  readdir: vi.fn().mockResolvedValue([]),
  unlink: vi.fn().mockResolvedValue(undefined),
  copyFile: vi.fn().mockResolvedValue(undefined),
  readlink: vi.fn().mockResolvedValue('/target'),
  symlink: vi.fn().mockResolvedValue(undefined),
}));

import { BackupService } from './backup';

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
} as any;

const service = new BackupService();
const execFileMock = (await import('child_process')).execFile as unknown as ReturnType<
  typeof vi.fn
>;

function execError(message: string): Error {
  const err = new Error(message);
  (err as any).stderr = message;
  return err;
}

describe('BackupService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    execQueue.length = 0;
  });

  describe('backupPostgres', () => {
    it('throws when DATABASE_URL is missing', async () => {
      const original = process.env.DATABASE_URL;
      delete process.env.DATABASE_URL;
      try {
        await expect(service.backupPostgres(logger)).rejects.toThrow('DATABASE_URL');
      } finally {
        process.env.DATABASE_URL = original;
      }
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it('dumps, backs up and extracts the snapshot id from JSON-lines output', async () => {
      execQueue.push(
        { stdout: '[]' }, // ensureRepo: snapshots
        { stdout: '' }, // pg_dump
        { stdout: '{"message_type":"status"}\n{"snapshot_id":"abc123"}\n' } // restic backup
      );

      const result = await service.backupPostgres(logger);

      expect(result.snapshotId).toBe('abc123');
      expect(result.sizeBytes).toBe(BigInt(1234));
      const commands = execFileMock.mock.calls.map((c) => [c[0], ...(c[1] as string[])]);
      expect(commands).toContainEqual([
        'pg_dump',
        process.env.DATABASE_URL,
        '-Fc',
        '-f',
        expect.any(String),
      ]);
      const backupCall = commands.find((c) => c[0] === 'restic' && c[1] === 'backup');
      expect(backupCall).toEqual(expect.arrayContaining(['--tag', 'postgres', '--json']));
    });

    it('initializes the repo when it does not exist yet', async () => {
      execQueue.push(
        { err: execError('Is there a repository at the following location?') },
        { stdout: '' }, // restic init
        { stdout: '' }, // pg_dump
        { stdout: '{"snapshot_id":"new-snap"}\n' } // restic backup
      );

      const result = await service.backupPostgres(logger);

      const commands = execFileMock.mock.calls.map((c) => [c[0], ...(c[1] as string[])]);
      expect(commands).toContainEqual(['restic', 'init']);
      expect(result.snapshotId).toBe('new-snap');
    });

    it('fails with a clear error on a wrong repo password instead of re-initing', async () => {
      execQueue.push({ err: execError('ciphertext verification failed') });

      await expect(service.backupPostgres(logger)).rejects.toThrow(/password is wrong/);
      const commands = execFileMock.mock.calls.map((c) => [c[0], ...(c[1] as string[])]);
      expect(commands).not.toContainEqual(['restic', 'init']);
    });

    it('surfaces unknown repository errors verbatim', async () => {
      execQueue.push({ err: execError('network is unreachable') });

      await expect(service.backupPostgres(logger)).rejects.toThrow(
        /Restic repository check failed/
      );
    });
  });

  describe('restore / check / listSnapshots', () => {
    it('restores the snapshot into the target dir', async () => {
      execQueue.push({ stdout: '' });

      await service.restore('snap-1', '/restore/here', logger);

      expect(execFileMock).toHaveBeenCalledWith(
        'restic',
        ['restore', 'snap-1', '--target', '/restore/here'],
        expect.objectContaining({ timeout: 300000 }),
        expect.any(Function)
      );
    });

    it('checks a snapshot with a data subset', async () => {
      execQueue.push({ stdout: '' });

      await service.check('snap-1', logger, 25);

      expect(execFileMock).toHaveBeenCalledWith(
        'restic',
        ['check', '--read-data-subset', '25%', 'snap-1'],
        expect.objectContaining({ timeout: 3600000 }),
        expect.any(Function)
      );
    });

    it('lists snapshots with an optional tag filter', async () => {
      execQueue.push({ stdout: '[{"id":"a"},{"id":"b"}]' });
      await expect(service.listSnapshots('postgres')).resolves.toHaveLength(2);
      expect(execFileMock).toHaveBeenCalledWith(
        'restic',
        ['snapshots', '--json', '--tag', 'postgres'],
        expect.anything(),
        expect.any(Function)
      );

      execQueue.push({ stdout: 'not-json' });
      await expect(service.listSnapshots()).resolves.toEqual([]);
    });
  });
});
