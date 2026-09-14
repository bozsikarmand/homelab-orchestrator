import { describe, it, expect, vi, beforeEach } from 'vitest';

type ExecCb = (e: Error | null, r?: unknown) => void;
const execFileMock = vi.hoisted(() =>
  vi.fn((_cmd: string, _args: string[], _opts: unknown, cb: ExecCb) =>
    cb(null, { stdout: '', stderr: '' })
  )
);

vi.mock('child_process', () => ({ execFile: execFileMock }));

vi.mock('fs/promises', () => ({
  access: vi.fn(),
  rm: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
  readdir: vi.fn().mockResolvedValue([]),
  readFile: vi.fn(),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { findUnique: vi.fn() },
}));

import { access } from 'fs/promises';
import { serviceRepository } from '../../repositories/service.js';
import { parseAppDirNames, buildGitSshCommand, gitStatus } from './git.js';

const accessMock = access as unknown as ReturnType<typeof vi.fn>;
const findUniqueMock = serviceRepository.findUnique as unknown as ReturnType<typeof vi.fn>;

describe('parseAppDirNames', () => {
  it('parses f<digits> directories and ignores everything else', () => {
    expect(parseAppDirNames(['f100', 'f42', 'README.md', 'f', 'f1x', '.git'])).toEqual([100, 42]);
  });

  it('returns an empty list for empty input', () => {
    expect(parseAppDirNames([])).toEqual([]);
  });
});

describe('buildGitSshCommand', () => {
  it('points ssh at the per-service key without host persistence', () => {
    expect(buildGitSshCommand('/tmp/deploy-key')).toBe(
      'ssh -i /tmp/deploy-key -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null'
    );
  });
});

describe('gitStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    execFileMock.mockImplementation((_c: string, _a: string[], _o: unknown, cb: ExecCb) =>
      cb(null, { stdout: '', stderr: '' })
    );
  });

  function svc(config: Record<string, unknown> = {}) {
    return { id: 'svc-1', config } as any;
  }

  function gitAnswers(answers: Record<string, string>) {
    execFileMock.mockImplementation((_c: string, args: string[], _o: unknown, cb: ExecCb) => {
      const key = args.join(' ');
      for (const [needle, stdout] of Object.entries(answers)) {
        if (key.includes(needle)) return cb(null, { stdout, stderr: '' });
      }
      cb(null, { stdout: '', stderr: '' });
    });
  }

  it('throws for unknown services', async () => {
    findUniqueMock.mockResolvedValue(null);
    await expect(gitStatus('nope')).rejects.toThrow('Service not found');
  });

  it('reports an uncloned repo with config defaults', async () => {
    findUniqueMock.mockResolvedValue(svc());
    accessMock.mockRejectedValue(new Error('no .git'));
    const status = await gitStatus('svc-1');
    expect(status).toEqual({ repoUrl: null, branch: 'main', lastCommit: null, dirty: false });
  });

  it('reads the repo url and branch from the service config', async () => {
    findUniqueMock.mockResolvedValue(
      svc({ git_repo_url: 'git@x:dev/repo.git', git_branch: 'prod' })
    );
    accessMock.mockRejectedValue(new Error('no .git'));
    const status = await gitStatus('svc-1');
    expect(status.repoUrl).toBe('git@x:dev/repo.git');
    expect(status.branch).toBe('prod');
  });

  it('reports the last commit and clean state for a cloned repo', async () => {
    findUniqueMock.mockResolvedValue(svc());
    accessMock.mockResolvedValue(undefined);
    gitAnswers({ 'log -1': 'abc123 initial import\n', 'status --porcelain': '' });
    const status = await gitStatus('svc-1');
    expect(status.lastCommit).toBe('abc123 initial import');
    expect(status.dirty).toBe(false);
  });

  it('marks the repo dirty when the working tree has changes', async () => {
    findUniqueMock.mockResolvedValue(svc());
    accessMock.mockResolvedValue(undefined);
    gitAnswers({ 'log -1': 'abc123 msg\n', 'status --porcelain': ' M f100/app.sql\n' });
    const status = await gitStatus('svc-1');
    expect(status.dirty).toBe(true);
  });

  it('falls back to unknown commit when git log fails', async () => {
    findUniqueMock.mockResolvedValue(svc());
    accessMock.mockResolvedValue(undefined);
    execFileMock.mockImplementation((_c: string, args: string[], _o: unknown, cb: ExecCb) => {
      if (args.join(' ').includes('log -1')) return cb(new Error('no commits yet'));
      cb(null, { stdout: '', stderr: '' } as never);
    });
    const status = await gitStatus('svc-1');
    expect(status.lastCommit).toBeNull();
    expect(status.dirty).toBe(false);
  });
});
