import { vi, describe, it, expect, beforeEach } from 'vitest';
import { EventEmitter } from 'events';

// DATABASE_URL must exist before runner.ts is imported (read at module load)
vi.hoisted(() => {
  process.env.DATABASE_URL = 'postgres://tf:tf@db:5432/terraform';
});

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    mkdirSync: vi.fn(),
    chmodSync: vi.fn(),
    statSync: vi.fn().mockReturnValue({ mode: 0o700 }),
  };
});

const fsPromisesMock = vi.hoisted(() => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  readdir: vi.fn(),
  access: vi.fn(),
  copyFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn(),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('fs/promises', () => ({
  ...fsPromisesMock,
  default: fsPromisesMock,
}));

const spawnMock = vi.hoisted(() => vi.fn());
const execMock = vi.hoisted(() => vi.fn());

vi.mock('child_process', () => ({
  spawn: spawnMock,
  exec: execMock,
  execFile: vi.fn(),
}));

vi.mock('../../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { TerraformRunner } from './runner.js';

/** A fake spawned child with real event emitters. */
class FakeChild {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  emitter = new EventEmitter();
  kill = vi.fn();
  on(event: string, cb: (...args: any[]) => void) {
    this.emitter.on(event, cb);
    return this;
  }
  emit(event: string, ...args: any[]) {
    this.emitter.emit(event, ...args);
  }
}

function primeSpawn() {
  const children: FakeChild[] = [];
  spawnMock.mockImplementation(() => {
    const child = new FakeChild();
    children.push(child);
    return child;
  });
  return children;
}

async function waitForSpawn(count = 1) {
  await vi.waitFor(() => {
    if (spawnMock.mock.results.length < count) throw new Error('not spawned yet');
  });
}

function dirent(name: string, kind: 'file' | 'dir' | 'link' = 'file') {
  return {
    name,
    isDirectory: () => kind === 'dir',
    isFile: () => kind === 'file',
    isSymbolicLink: () => kind === 'link',
  };
}

describe('TerraformRunner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spawnMock.mockReset();
    execMock.mockReset();
  });

  describe('getExecutable', () => {
    it('prefers tofu, falls back to terraform, throws when neither exists', async () => {
      execMock.mockImplementation(
        (cmd: string, cb: (e: Error | null, so?: string, se?: string) => void) => {
          if (cmd.startsWith('tofu')) cb(null, 'OpenTofu v1.7', '');
          else cb(new Error('not found'));
        }
      );
      await expect(TerraformRunner.getExecutable()).resolves.toBe('tofu');

      execMock.mockImplementation(
        (cmd: string, cb: (e: Error | null, so?: string, se?: string) => void) => {
          cb(new Error('not found'));
        }
      );
      await expect(TerraformRunner.getExecutable()).rejects.toThrow(/Neither tofu nor terraform/);
    });
  });

  describe('workspace management', () => {
    it('prepareWorkspace copies tf sources, shared files and resolves module paths', async () => {
      fsPromisesMock.access
        .mockResolvedValueOnce(undefined) // services/<slug>/terraform exists
        .mockRejectedValue(new Error('exists')); // shared/dest checks
      fsPromisesMock.readdir
        .mockResolvedValueOnce([
          dirent('main.tf'),
          dirent('skip.txt'),
          dirent('.git', 'dir'),
          dirent('modules', 'dir'),
        ])
        .mockResolvedValueOnce([dirent('nested.tf')]) // modules/ recursion
        .mockResolvedValueOnce(['shared.tf']) // _shared listing (plain names)
        .mockResolvedValueOnce(['main.tf']); // workspace listing (plain names)
      fsPromisesMock.readFile.mockResolvedValue('module "x" {\n  source = "../../core"\n}\n');

      const runner = new TerraformRunner();
      const ws = await runner.prepareWorkspace('org-1', 'svc-1', 'docker-host');

      expect(ws).toContain('org-1');
      expect(fsPromisesMock.copyFile).toHaveBeenCalledWith(
        expect.stringContaining('main.tf'),
        expect.stringContaining('main.tf')
      );
      // .txt skipped, hidden dirs skipped, nested .tf copied
      expect(fsPromisesMock.copyFile).toHaveBeenCalledWith(
        expect.stringContaining('nested.tf'),
        expect.stringContaining('nested.tf')
      );
      const copiedPaths = fsPromisesMock.copyFile.mock.calls.map((c) => String(c[1]));
      expect(copiedPaths.some((p) => p.includes('.git'))).toBe(false);
      expect(copiedPaths.some((p) => p.includes('skip.txt'))).toBe(false);
      // _shared file copied because the service does not define it
      expect(fsPromisesMock.copyFile).toHaveBeenCalledWith(
        expect.stringContaining('_shared/shared.tf'),
        expect.stringContaining('shared.tf')
      );
      // relative module source rewritten to an absolute path
      const written = fsPromisesMock.writeFile.mock.calls.at(-1);
      expect(String(written[1])).toContain('source = "');
      expect(String(written[1])).not.toContain('source = "../');
    });

    it('falls back to the applications catalog when the services catalog misses', async () => {
      fsPromisesMock.access.mockRejectedValue(new Error('ENOENT'));
      fsPromisesMock.readdir
        .mockResolvedValueOnce([dirent('main.tf')]) // tf source copy
        .mockResolvedValue([]); // empty _shared + workspace listings
      fsPromisesMock.readFile.mockResolvedValue('no modules here');

      const runner = new TerraformRunner();
      await runner.prepareWorkspace('org-1', 'svc-1', 'custom-app');
      expect(fsPromisesMock.copyFile).toHaveBeenCalledWith(
        expect.stringContaining('applications'),
        expect.any(String)
      );
    });

    it('writeBackendConfig writes the pg backend schema', async () => {
      const runner = new TerraformRunner();
      await runner.writeBackendConfig('/ws', 'svc_1_schema');
      expect(fsPromisesMock.writeFile).toHaveBeenCalledWith(
        expect.stringContaining('backend.tf'),
        expect.stringContaining('schema_name = "svc_1_schema"')
      );
    });

    it('writeTfvars serializes vars as indented JSON', async () => {
      const runner = new TerraformRunner();
      await runner.writeTfvars('/ws', { name: 'svc', count: 2 });
      expect(fsPromisesMock.writeFile).toHaveBeenCalledWith(
        expect.stringContaining('terraform.tfvars.json'),
        JSON.stringify({ name: 'svc', count: 2 }, null, 2)
      );
    });
  });

  describe('command execution', () => {
    it('init includes the pg backend config from DATABASE_URL', async () => {
      const children = primeSpawn();
      execMock.mockImplementation((_c: string, cb: (e: Error | null) => void) => cb(null));
      const runner = new TerraformRunner({ EXTRA: '1' });
      const promise = runner.init('/ws/org/svc');

      await waitForSpawn();
      expect(runner.running).toBe(true);
      expect(spawnMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining([
          'init',
          '-no-color',
          '-upgrade',
          expect.stringMatching(/^-backend-config=conn_str=/),
        ]),
        expect.objectContaining({
          cwd: '/ws/org/svc',
          env: expect.objectContaining({ EXTRA: '1' }),
        })
      );

      children[0].emit('close', 0);
      const result = await promise;
      expect(result).toEqual({ success: true, exitCode: 0, output: '' });
      expect(runner.running).toBe(false);
    });

    it('masks the pg backend credentials in the logged command line', async () => {
      const children = primeSpawn();
      execMock.mockImplementation((_c: string, cb: (e: Error | null) => void) => cb(null));
      const runner = new TerraformRunner({});
      const logs: { message: string }[] = [];
      runner.on('log', (e: { message: string }) => logs.push(e));
      const promise = runner.init('/ws/org/svc');

      await waitForSpawn();
      const running = logs.find((l) => l.message.startsWith('Running:'));
      expect(running).toBeDefined();
      // credentials are stripped from the conn_str entirely (auth moves to
      // PGUSER/PGPASSWORD in the child env) — neither the raw nor a masked
      // userinfo may appear in the log
      expect(running!.message).toContain('conn_str=postgres://db:5432/terraform');
      expect(running!.message).not.toContain(':tf@');
      expect(running!.message).not.toContain('tf:***');

      children[0].emit('close', 0);
      await promise;
    });

    it('passes PGUSER/PGPASSWORD via the child environment, not argv', async () => {
      const children = primeSpawn();
      execMock.mockImplementation((_c: string, cb: (e: Error | null) => void) => cb(null));
      const runner = new TerraformRunner({});
      const promise = runner.init('/ws/org/svc');

      await waitForSpawn();
      expect(spawnMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining(['init']),
        expect.objectContaining({
          env: expect.objectContaining({ PGUSER: 'tf', PGPASSWORD: 'tf' }),
        })
      );
      // and the password must not be in the argv either
      const argv = spawnMock.mock.calls[0][1] as string[];
      expect(argv.join(' ')).not.toContain(':tf@');

      children[0].emit('close', 0);
      await promise;
    });

    it('emits parsed log lines and a complete event; non-zero exit reports an error', async () => {
      primeSpawn();
      execMock.mockImplementation((_c: string, cb: (e: Error | null) => void) => cb(null));
      const runner = new TerraformRunner();
      const logs: any[] = [];
      runner.on('log', (l) => logs.push(l));
      const completes: any[] = [];
      runner.on('complete', (r) => completes.push(r));

      const promise = runner.apply('/ws');
      await waitForSpawn();
      const [child] = (spawnMock.mock.results.map((r) => r.value) as FakeChild[]).slice(-1);
      child.stdout.emit(
        'data',
        Buffer.from('Warning: deprecated arg\nError: boom\nApply complete!')
      );
      child.stderr.emit('data', Buffer.from('stderr text\n'));
      child.emit('close', 1);

      const result = await promise;
      expect(result.success).toBe(false);
      expect(result.error).toContain('code 1');
      expect(logs.map((l) => l.level)).toContain('WARN');
      expect(logs.map((l) => l.level)).toContain('ERROR');
      expect(completes).toHaveLength(1);
    });

    it('refuses concurrent runs', async () => {
      primeSpawn();
      execMock.mockImplementation((_c: string, cb: (e: Error | null) => void) => cb(null));
      const runner = new TerraformRunner();
      const first = runner.plan('/ws');
      await waitForSpawn();
      await expect(runner.plan('/ws')).rejects.toThrow(/already running/);
      const [child] = (spawnMock.mock.results.map((r) => r.value) as FakeChild[]).slice(-1);
      child.emit('close', 0);
      await first;
    });

    it('getOutput parses JSON output and tolerates failures', async () => {
      primeSpawn();
      execMock.mockImplementation((_c: string, cb: (e: Error | null) => void) => cb(null));
      const runner = new TerraformRunner();

      const p1 = runner.getOutput('/ws');
      await waitForSpawn();
      let child = spawnMock.mock.results.at(-1)?.value as FakeChild;
      child.stdout.emit('data', Buffer.from('{"ip":{"value":"10.0.0.1"}}'));
      child.emit('close', 0);
      await expect(p1).resolves.toEqual({ ip: { value: '10.0.0.1' } });

      const p2 = runner.getOutput('/ws');
      await waitForSpawn(2);
      child = spawnMock.mock.results.at(-1)?.value as FakeChild;
      child.stdout.emit('data', Buffer.from('not json'));
      child.emit('close', 0);
      await expect(p2).resolves.toEqual({});
    });

    it('cancel kills the process and spawn errors resolve as failures', async () => {
      const children = primeSpawn();
      execMock.mockImplementation((_c: string, cb: (e: Error | null) => void) => cb(null));
      const runner = new TerraformRunner();

      const promise = runner.destroy('/ws');
      await waitForSpawn();
      runner.cancel();
      expect(children[0].kill).toHaveBeenCalledWith('SIGTERM');

      children[0].emit('error', new Error('spawn ENOENT'));
      const result = await promise;
      expect(result).toEqual(
        expect.objectContaining({ success: false, exitCode: 1, error: 'spawn ENOENT' })
      );
    });
  });
});
