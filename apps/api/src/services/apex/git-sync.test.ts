import { describe, it, expect, vi, beforeEach } from 'vitest';

type ExecCb = (e: Error | null, r?: unknown) => void;

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('fs/promises', () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  rename: vi.fn().mockResolvedValue(undefined),
  access: vi.fn().mockResolvedValue(undefined), // repo exists -> fetch path
  readdir: vi.fn().mockResolvedValue([{ isDirectory: () => true, name: 'f100' }]),
  mkdtemp: vi.fn().mockResolvedValue('/tmp/apex-git-key-xyz'),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn(),
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { findUnique: vi.fn() },
}));

vi.mock('../secrets-manager.js', () => ({
  getSecretsManager: vi.fn(),
}));

vi.mock('./common.js', () => ({
  resolveApexTargets: vi.fn().mockResolvedValue({
    dbIp: '10.0.0.11',
    webIp: '10.0.0.12',
    isSingle: false,
    sshArgs: [],
    scpArgs: ['-o', 'BatchMode=yes'],
  }),
  runOnDb: vi.fn(),
  runOnWeb: vi.fn(),
  uploadRuntimeScript: vi.fn().mockResolvedValue(undefined),
  scpToDb: vi.fn().mockResolvedValue(undefined),
  getApexPdbName: vi.fn().mockReturnValue('FREEPDB1'),
}));

import { execFile } from 'child_process';
import { readdir, access } from 'fs/promises';
import { serviceRepository } from '../../repositories/service.js';
import { getSecretsManager } from '../secrets-manager.js';
import { runOnDb } from './common.js';
import { exportToGit, importFromGit } from './git.js';

const execMock = execFile as unknown as ReturnType<typeof vi.fn>;
const findUniqueMock = serviceRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
const getSecretsManagerMock = getSecretsManager as unknown as ReturnType<typeof vi.fn>;
const runOnDbMock = runOnDb as unknown as ReturnType<typeof vi.fn>;

const service = (config: Record<string, unknown> = {}) => ({ id: 'svc-1', config }) as any;

let porcelain = ''; // git status --porcelain output

beforeEach(() => {
  vi.clearAllMocks();
  porcelain = '';
  runOnDbMock.mockResolvedValue({ stdout: '', stderr: '' });
  runOnDbMock
    .mockResolvedValueOnce({ stdout: '', stderr: '' }) // export run
    .mockResolvedValueOnce({ stdout: '/tmp/apex_export_1\n', stderr: '' }); // locate dir
  (access as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  execMock.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: ExecCb) => {
    if (cmd === 'git' && args.join(' ').includes('status --porcelain')) {
      return cb(null, { stdout: porcelain, stderr: '' });
    }
    cb(null, { stdout: '', stderr: '' });
  });
});

describe('exportToGit', () => {
  it('throws for unknown services', async () => {
    findUniqueMock.mockResolvedValue(null);
    await expect(exportToGit('nope', { direction: 'export', appIds: [1] })).rejects.toThrow(
      'Service not found'
    );
  });

  it('requires at least one application id', async () => {
    findUniqueMock.mockResolvedValue(service());
    await expect(exportToGit('svc-1', { direction: 'export', appIds: [] })).rejects.toThrow(
      /At least one application ID/
    );
  });

  it('throws when the export directory is missing on the DB VM', async () => {
    findUniqueMock.mockResolvedValue(service());
    runOnDbMock.mockReset();
    runOnDbMock
      .mockResolvedValue({ stdout: '', stderr: '' })
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
      .mockResolvedValueOnce({ stdout: '\n', stderr: '' });
    await expect(exportToGit('svc-1', { direction: 'export', appIds: [100] })).rejects.toThrow(
      /Export directory not found/
    );
  });

  it('exports, extracts and skips the commit when nothing changed', async () => {
    findUniqueMock.mockResolvedValue(service());
    await exportToGit('svc-1', { direction: 'export', appIds: [100] });

    expect(runOnDbMock).toHaveBeenCalledWith(
      expect.anything(),
      'WORKSPACE=CENTRAL /tmp/apex-export.sh 100',
      { timeout: 300000 }
    );
    // tarball downloaded via scp
    const scpCall = execMock.mock.calls.find((c) => c[0] === 'scp');
    expect(scpCall[1][scpCall[1].length - 2]).toMatch(/^deploy@10\.0\.0\.11:\/tmp\/apex-export-/);
    // clean tree -> no commit, no push
    const gitCalls = execMock.mock.calls.filter((c) => c[0] === 'git').map((c) => c[1].join(' '));
    expect(gitCalls.some((c) => c.startsWith('commit'))).toBe(false);
  });

  it('commits with a custom message', async () => {
    findUniqueMock.mockResolvedValue(service());
    porcelain = ' M f100/app.sql\n';
    await exportToGit('svc-1', {
      direction: 'export',
      appIds: [100],
      message: 'manual export',
    });
    const commit = execMock.mock.calls.find(
      (c) => c[0] === 'git' && c[1].join(' ').includes('commit -m')
    );
    expect(commit).toBeDefined();
    expect(commit[1][commit[1].indexOf('-m') + 1]).toBe('manual export');
  });

  it('pushes with the deploy key when the repo url and key are configured', async () => {
    findUniqueMock.mockResolvedValue(service({ git_repo_url: 'git@x:dev/repo.git' }));
    getSecretsManagerMock.mockResolvedValue({
      readServiceSecrets: vi.fn().mockResolvedValue({ git_deploy_key: 'PRIVATE KEY' }),
    });
    porcelain = ' M f100/app.sql';
    await exportToGit('svc-1', { direction: 'export', appIds: [100] });
    const push = execMock.mock.calls.find(
      (c) => c[0] === 'git' && c[1].join(' ').includes('push origin')
    );
    expect(push).toBeDefined();
    expect(String(push[2].env.GIT_SSH_COMMAND)).toContain(
      'ssh -i /tmp/apex-git-key-xyz/deploy_key'
    );
  });

  it('clones when the repo does not exist locally yet', async () => {
    findUniqueMock.mockResolvedValue(service({ git_repo_url: 'git@x:dev/repo.git' }));
    (access as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('no .git'));
    await exportToGit('svc-1', { direction: 'export', appIds: [100] });
    const clone = execMock.mock.calls.find(
      (c) => c[0] === 'git' && c[1].join(' ').startsWith('clone')
    );
    expect(clone).toBeDefined();
  });
});

describe('importFromGit', () => {
  it('throws for unknown services', async () => {
    findUniqueMock.mockResolvedValue(null);
    await expect(importFromGit('nope', { direction: 'import' })).rejects.toThrow(
      'Service not found'
    );
  });

  it('discovers app ids from the repository directories', async () => {
    findUniqueMock.mockResolvedValue(service());
    await importFromGit('svc-1', { direction: 'import' });
    expect(runOnDbMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/apex-import\.sh \/tmp\/apex-import-svc-1-\d+ 100$/),
      { timeout: 600000 }
    );
  });

  it('throws when the repository has no application directories', async () => {
    findUniqueMock.mockResolvedValue(service());
    (readdir as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await expect(importFromGit('svc-1', { direction: 'import' })).rejects.toThrow(
      /No application directories/
    );
  });

  it('imports explicit app ids through the staging directory', async () => {
    findUniqueMock.mockResolvedValue(service());
    await importFromGit('svc-1', { direction: 'import', appIds: [100, 101] });
    const tarCalls = execMock.mock.calls.filter((c) => c[0] === 'tar' && c[1][0] === '-czf');
    expect(tarCalls).toHaveLength(2);
    expect(runOnDbMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('WORKSPACE=CENTRAL'),
      { timeout: 600000 }
    );
  });
});
