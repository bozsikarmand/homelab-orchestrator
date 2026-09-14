import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { findUnique: vi.fn() },
}));

vi.mock('./common.js', () => ({
  resolveApexTargets: vi.fn().mockResolvedValue({
    dbIp: '10.0.0.11',
    webIp: '10.0.0.12',
    isSingle: false,
    sshArgs: [],
    scpArgs: [],
  }),
  runOnDb: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
  runOnWeb: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
  uploadRuntimeScript: vi.fn().mockResolvedValue(undefined),
  getApexPdbName: vi.fn().mockReturnValue('FREEPDB1'),
  scpToDb: vi.fn(),
}));

vi.mock('../backup.js', () => ({
  BackupService: vi.fn().mockImplementation(function () {
    return { backupVmSnapshots: vi.fn().mockResolvedValue(undefined) };
  }),
}));

vi.mock('../../jobs/log.js', () => ({
  JobLogger: vi.fn().mockImplementation(function () {
    return { info: vi.fn(), warn: vi.fn() };
  }),
}));

import { serviceRepository } from '../../repositories/service.js';
import { runOnDb, runOnWeb, uploadRuntimeScript, getApexPdbName } from './common.js';
import { BackupService } from '../backup.js';
import {
  extractVersion,
  getInstalledVersions,
  updateComponent,
  listWorkspaces,
  createWorkspace,
  deleteWorkspace,
} from './lifecycle.js';

const findUniqueMock = serviceRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
const runOnDbMock = runOnDb as unknown as ReturnType<typeof vi.fn>;
const runOnWebMock = runOnWeb as unknown as ReturnType<typeof vi.fn>;
const uploadMock = uploadRuntimeScript as unknown as ReturnType<typeof vi.fn>;

const service = { id: 'svc-1', vmId: 200, config: { oracle_version: '26ai' } } as any;

describe('extractVersion', () => {
  it('trims output and returns null for empty input', () => {
    expect(extractVersion('  24.1.0.0.0  \n')).toBe('24.1.0.0.0');
    expect(extractVersion('')).toBeNull();
    expect(extractVersion('   ')).toBeNull();
  });

  it('extracts the first capture group of a pattern', () => {
    expect(extractVersion('ords 24.1.7', /(\d+\.\d+\.\d+)/)).toBe('24.1.7');
    expect(extractVersion('no match here', /(\d+\.\d+)/)).toBeNull();
  });
});

describe('getInstalledVersions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('throws for unknown services', async () => {
    findUniqueMock.mockResolvedValue(null);
    await expect(getInstalledVersions('nope')).rejects.toThrow('Service not found');
  });

  it('collects versions from all four components', async () => {
    findUniqueMock.mockResolvedValue(service);
    runOnDbMock.mockResolvedValueOnce({ stdout: '24.1.0.0.0\n', stderr: '' });
    runOnWebMock
      .mockResolvedValueOnce({ stdout: 'unknown\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: 'Server version: 10.1.2\n', stderr: '' });
    runOnDbMock.mockResolvedValueOnce({
      stdout: 'oracle-ai-database-free-26ai-23.26.0-1\n',
      stderr: '',
    });

    const versions = await getInstalledVersions('svc-1');
    expect(versions.apex).toBe('24.1.0.0.0');
    expect(versions.ords).toBeNull(); // unknown does not match the pattern
    expect(versions.tomcat).toBe('10.1.2');
    expect(versions.oracle).toBe('26ai');
  });

  it('falls back to the three-part ORDS pattern and tolerates failures', async () => {
    findUniqueMock.mockResolvedValue(service);
    runOnDbMock.mockRejectedValue(new Error('db down'));
    runOnWebMock
      .mockResolvedValueOnce({ stdout: 'ORDS Release 24.1.7\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: '', stderr: '' });
    runOnDbMock.mockResolvedValueOnce({ stdout: '', stderr: '' });

    const versions = await getInstalledVersions('svc-1');
    expect(versions.apex).toBeNull(); // rejected promise -> null
    expect(versions.ords).toBe('24.1.7');
    expect(versions.tomcat).toBeNull();
  });
});

describe('updateComponent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps rejected/resolved defaults from earlier tests —
    // re-establish the happy-path behaviour explicitly.
    runOnDbMock.mockResolvedValue({ stdout: '', stderr: '' });
    runOnWebMock.mockResolvedValue({ stdout: '', stderr: '' });
    uploadMock.mockResolvedValue(undefined);
  });
  it('throws for unknown services', async () => {
    findUniqueMock.mockResolvedValue(null);
    await expect(updateComponent('nope', 'ords', '24.1')).rejects.toThrow('Service not found');
  });

  it('updates ords via the web VM and restarts tomcat', async () => {
    findUniqueMock.mockResolvedValue(service);
    await updateComponent('svc-1', 'ords', '24.1.7');
    expect(uploadMock).toHaveBeenCalledWith(
      expect.anything(),
      'install-ords.sh',
      '/tmp/install-ords.sh',
      'web'
    );
    expect(runOnWebMock).toHaveBeenCalledWith(
      expect.anything(),
      'sudo /tmp/install-ords.sh --version 24.1.7',
      { timeout: 600000 }
    );
    expect(runOnWebMock).toHaveBeenCalledWith(expect.anything(), 'sudo systemctl restart tomcat', {
      timeout: 60000,
    });
  });

  it('updates apex on the DB VM with the upgrade flag', async () => {
    findUniqueMock.mockResolvedValue(service);
    await updateComponent('svc-1', 'apex', '24.2');
    expect(uploadMock).toHaveBeenCalledWith(
      expect.anything(),
      'install-apex.sh',
      '/tmp/install-apex.sh',
      'db'
    );
    expect(runOnDbMock).toHaveBeenCalledWith(
      expect.anything(),
      'sudo /tmp/install-apex.sh --version 24.2 --upgrade',
      { timeout: 1200000 }
    );
  });

  it.each([
    ['26ai', 'oracle-ai-database-free-26ai*', 'oracle-free-26ai'],
    ['23ai', 'oracle-database-free-23ai*', 'oracle-database-free-23ai'],
    ['21c', 'oracle-database-xe-21c*', 'oracle-xe-21c'],
    ['19c', 'oracle-database-xe-19c*', 'oracle-xe-19c'],
  ])('updates oracle %s via the %s package', async (version, pkg, svcName) => {
    findUniqueMock.mockResolvedValue({ ...service, config: { oracle_version: version } });
    await updateComponent('svc-1', 'oracle', 'latest');
    expect(runOnDbMock).toHaveBeenCalledWith(expect.anything(), `sudo dnf update -y '${pkg}'`, {
      timeout: 1800000,
    });
    expect(runOnDbMock).toHaveBeenCalledWith(
      expect.anything(),
      `sudo systemctl restart ${svcName} || true`,
      { timeout: 300000 }
    );
  });

  it('falls back to the 26ai package map for unknown versions', async () => {
    findUniqueMock.mockResolvedValue({ ...service, config: { oracle_version: '99x' } });
    await updateComponent('svc-1', 'oracle', 'latest');
    expect(runOnDbMock).toHaveBeenCalledWith(
      expect.anything(),
      "sudo dnf update -y 'oracle-ai-database-free-26ai*'",
      { timeout: 1800000 }
    );
  });

  it('takes a VM snapshot first when preBackup is requested', async () => {
    findUniqueMock.mockResolvedValue(service);
    await updateComponent('svc-1', 'tomcat', '10.2', { preBackup: true });
    const backup = (BackupService as unknown as ReturnType<typeof vi.fn>).mock.results[0].value;
    expect(backup.backupVmSnapshots).toHaveBeenCalledWith(expect.anything(), { vmIds: [200] });
  });

  it('rejects unsupported components', async () => {
    findUniqueMock.mockResolvedValue(service);
    await expect(updateComponent('svc-1', 'nginx' as any, '1')).rejects.toThrow(
      /Unsupported component/
    );
  });
});

describe('workspaces', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps rejected/resolved defaults from earlier tests —
    // re-establish the happy-path behaviour explicitly.
    runOnDbMock.mockResolvedValue({ stdout: '', stderr: '' });
    runOnWebMock.mockResolvedValue({ stdout: '', stderr: '' });
    uploadMock.mockResolvedValue(undefined);
  });
  it('listWorkspaces parses sqlplus output', async () => {
    findUniqueMock.mockResolvedValue(service);
    runOnDbMock.mockResolvedValue({
      stdout: '\n---\nADMIN 0\nMY_APP 137\n\n',
      stderr: '',
    });
    const workspaces = await listWorkspaces('svc-1');
    expect(workspaces).toEqual([
      { name: 'ADMIN', id: 0 },
      { name: 'MY_APP', id: 137 },
    ]);
    expect(runOnDbMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('alter session set container = FREEPDB1'),
      { timeout: 30000 }
    );
  });

  it('createWorkspace uploads the script and passes optional dev user args', async () => {
    findUniqueMock.mockResolvedValue(service);
    await createWorkspace('svc-1', 'NEW_WS', {
      devUsername: 'dev1',
      devPassword: 'pw',
      devEmail: 'd@x.dev',
    });
    expect(uploadMock).toHaveBeenCalledWith(
      expect.anything(),
      'manage-workspace.sh',
      '/tmp/manage-workspace.sh'
    );
    expect(runOnDbMock).toHaveBeenCalledWith(
      expect.anything(),
      'sudo ORACLE_PDB=FREEPDB1 /tmp/manage-workspace.sh create NEW_WS dev1 pw d@x.dev',
      { timeout: 300000 }
    );
  });

  it('createWorkspace tolerates missing dev options', async () => {
    findUniqueMock.mockResolvedValue(service);
    await createWorkspace('svc-1', 'SOLO');
    expect(runOnDbMock).toHaveBeenCalledWith(
      expect.anything(),
      'sudo ORACLE_PDB=FREEPDB1 /tmp/manage-workspace.sh create SOLO   ',
      { timeout: 300000 }
    );
  });

  it('deleteWorkspace runs the delete subcommand', async () => {
    findUniqueMock.mockResolvedValue(service);
    await deleteWorkspace('svc-1', 'OLD_WS');
    expect(runOnDbMock).toHaveBeenCalledWith(
      expect.anything(),
      'sudo ORACLE_PDB=FREEPDB1 /tmp/manage-workspace.sh delete OLD_WS',
      { timeout: 300000 }
    );
  });
});
