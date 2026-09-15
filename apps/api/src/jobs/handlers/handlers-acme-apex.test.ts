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
vi.mock('../../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findUnique']),
}));
vi.mock('../../repositories/backup.js', () => ({
  backupRepository: repoMockH(['findFirst']),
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

const fsMock = vi.hoisted(() => ({
  readdir: vi.fn(),
}));
vi.mock('fs/promises', () => ({ ...fsMock, default: fsMock }));

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock }));

import { jobRepository } from '../../repositories/job.js';
import { serviceRepository } from '../../repositories/service.js';
import { backupRepository } from '../../repositories/backup.js';
import { handleAcmeRenewal } from './acme-renewal.js';
import { handleApexBackupDrill } from './apex-backup-drill.js';

const jobs = jobRepository as any;
const services = serviceRepository as any;
const backups = backupRepository as any;

const job = (data: Record<string, unknown>): any => ({ data });

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  delete process.env.ACME_PLUGIN;
});

describe('handleAcmeRenewal', () => {
  function primeExec(error: Error | null = null) {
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
        cb(error, { stdout: 'cert obtained', stderr: '' });
      }
    );
  }

  it('completes immediately without domains', async () => {
    await handleAcmeRenewal(job({ jobId: 'j1', orgId: 'org-1', email: 'a@b.co', domains: [] }));

    expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('No domains'));
    expect(execFileMock).not.toHaveBeenCalled();
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED', progress: 100 }),
      })
    );
  });

  it('runs certbot with the default plugin and org-scoped dirs', async () => {
    primeExec();

    await handleAcmeRenewal(
      job({ jobId: 'j1', orgId: 'org-1', email: 'a@b.co', domains: ['app.example.com'] })
    );

    const [, args, opts] = execFileMock.mock.calls[1]; // [0] is mkdir
    expect(args).toContain('--dns-route53');
    expect(args).toContain('--config-dir');
    expect(args[args.indexOf('--config-dir') + 1]).toBe('/etc/letsencrypt/org-1/config');
    expect(args[args.indexOf('-d') + 1]).toBe('app.example.com');
    expect(opts.timeout).toBe(600000);
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED' }),
      })
    );
  });

  it('replaces the challenge plugin via ACME_PLUGIN', async () => {
    process.env.ACME_PLUGIN = 'dns-cloudflare';
    primeExec();

    await handleAcmeRenewal(
      job({ jobId: 'j1', orgId: 'org-1', email: 'a@b.co', domains: ['x.example.com'] })
    );

    const certbotCall = execFileMock.mock.calls[1];
    expect(certbotCall[1]).toContain('--dns-cloudflare');
    expect(certbotCall[1]).not.toContain('--dns-route53');
  });

  it('fails the job when certbot errors', async () => {
    primeExec(new Error('rate limited'));
    // mkdir succeeds, certbot fails
    execFileMock.mockImplementationOnce(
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

    await handleAcmeRenewal(
      job({ jobId: 'j1', orgId: 'org-1', email: 'a@b.co', domains: ['x.example.com'] })
    );

    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', error: 'rate limited' }),
      })
    );
  });
});

describe('handleApexBackupDrill', () => {
  const apexService = { id: 'svc-apex', catalogSlug: 'apex', name: 'apex' };

  function primeHappy(stdout: string) {
    services.findUnique.mockResolvedValue(apexService);
    backups.findFirst.mockResolvedValue({
      id: 'bkp-1',
      metadata: { resticSnapshotId: 'snap-1', serviceId: 'svc-apex' },
    });
    apexCommonMock.resolveApexTargets.mockResolvedValue({ dbIp: '10.0.0.2' });
    backupServiceMock.restore.mockResolvedValue(undefined);
    fsMock.readdir.mockResolvedValue(['expdp-2026.tar.gz']);
    apexCommonMock.runOnDb
      .mockResolvedValueOnce({ stdout: '' }) // mkdir + tar
      .mockResolvedValueOnce({ stdout }) // drill script
      .mockResolvedValueOnce({ stdout: '' }); // cleanup
  }

  it('rejects non-APEX services', async () => {
    services.findUnique.mockResolvedValue({ id: 'svc-1', catalogSlug: 'postgres' });
    await expect(handleApexBackupDrill(job({ jobId: 'j1', serviceId: 'svc-1' }))).rejects.toThrow(
      /Not an APEX service/
    );
  });

  it('requires a completed expdp backup with a snapshot id', async () => {
    services.findUnique.mockResolvedValue(apexService);
    backups.findFirst.mockResolvedValue(null);
    await expect(
      handleApexBackupDrill(job({ jobId: 'j1', serviceId: 'svc-apex' }))
    ).rejects.toThrow(/No completed ORACLE_EXPDB backup/);

    backups.findFirst.mockResolvedValue({ id: 'bkp-2', metadata: {} });
    await expect(
      handleApexBackupDrill(job({ jobId: 'j1', serviceId: 'svc-apex' }))
    ).rejects.toThrow(/no restic snapshot ID/);
  });

  it('runs the drill end-to-end and reports PASS', async () => {
    primeHappy('importing...\nDRILL RESULT: PASS\nobjects verified');

    await handleApexBackupDrill(job({ jobId: 'j1', serviceId: 'svc-apex' }));

    expect(backupServiceMock.restore).toHaveBeenCalledWith(
      'snap-1',
      expect.stringContaining('drill-bkp-1'),
      expect.anything()
    );
    expect(apexCommonMock.scpToDb).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('expdp-2026.tar.gz'),
      '/tmp/expdp-2026.tar.gz'
    );
    expect(apexCommonMock.uploadRuntimeScript).toHaveBeenCalledWith(
      expect.anything(),
      'db-restore-drill.sh',
      '/tmp/db-restore-drill.sh'
    );
    const drillCall = apexCommonMock.runOnDb.mock.calls[1];
    expect(drillCall[1]).toContain('/tmp/db-restore-drill.sh');
    expect(loggerMock.info).toHaveBeenCalledWith('DRILL RESULT: PASS');
    expect(loggerMock.progress).toHaveBeenLastCalledWith(100);
  });

  it('throws when the drill reports failure', async () => {
    primeHappy('DRILL RESULT: FAIL — impdp error');

    await expect(
      handleApexBackupDrill(job({ jobId: 'j1', serviceId: 'svc-apex' }))
    ).rejects.toThrow(/Restore drill FAILED/);
  });

  it('fails when the snapshot contains no tarball', async () => {
    primeHappy('');
    fsMock.readdir.mockResolvedValue(['readme.txt']);

    await expect(
      handleApexBackupDrill(job({ jobId: 'j1', serviceId: 'svc-apex' }))
    ).rejects.toThrow(/No tarball/);
  });
});
