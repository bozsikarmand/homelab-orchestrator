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

const monitorMock = vi.hoisted(() => ({
  collectAll: vi.fn(),
  evaluateAlerts: vi.fn(),
}));

vi.mock('../../services/monitor.js', () => ({
  MonitorService: class {
    collectAll = monitorMock.collectAll;
    evaluateAlerts = monitorMock.evaluateAlerts;
  },
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../../repositories/job.js', () => ({ jobRepository: repoMockH(['update']) }));
vi.mock('../../repositories/securityScan.js', () => ({
  securityScanRepository: repoMockH(['create', 'update']),
}));
vi.mock('../../repositories/ctLogMonitor.js', () => ({
  ctLogMonitorRepository: repoMockH(['findUnique', 'update']),
}));
vi.mock('../../repositories/backupIntegrityReport.js', () => ({
  backupIntegrityReportRepository: repoMockH(['update']),
}));
vi.mock('../../repositories/backupTarget.js', () => ({
  backupTargetRepository: repoMockH(['findUnique']),
}));

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock }));

import { jobRepository } from '../../repositories/job.js';
import { securityScanRepository } from '../../repositories/securityScan.js';
import { ctLogMonitorRepository } from '../../repositories/ctLogMonitor.js';
import { handleBackupIntegrityReport } from './backup-integrity-report.js';
import { handleCtLogCheck } from './ct-log-check.js';
import { handleHealthCheck } from './health-check.js';
import { handleSecurityScan } from './security-scan.js';

const jobs = jobRepository as any;
const scans = securityScanRepository as any;
const ctLogs = ctLogMonitorRepository as any;

const job = (data: Record<string, unknown>): any => ({ data });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('handleHealthCheck', () => {
  it('collects results and evaluates alert rules against them', async () => {
    monitorMock.collectAll.mockResolvedValue([{ id: 'r1' }]);

    await handleHealthCheck(job({ jobId: 'j1' }));

    expect(monitorMock.collectAll).toHaveBeenCalled();
    expect(monitorMock.evaluateAlerts).toHaveBeenCalledWith([{ id: 'r1' }]);
  });
});

describe('handleSecurityScan', () => {
  function primeExec(handlers: Record<string, (args: string[]) => string>) {
    execFileMock.mockImplementation(
      (cmd: string, args: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) => {
        if (cmd === 'which') return cb(new Error('not found'));
        const out = handlers[cmd]?.(args) ?? '';
        cb(null, { stdout: out, stderr: '' });
      }
    );
  }

  it('fails gracefully when trivy is not installed', async () => {
    scans.create.mockResolvedValue({ id: 'scan-1' });
    primeExec({});

    await handleSecurityScan(job({ jobId: 'j1', orgId: 'org-1', target: '/app' }));

    expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('Trivy not installed'));
    expect(scans.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) })
    );
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', error: 'Trivy not installed' }),
      })
    );
  });

  it('parses trivy JSON into findings and severity summary', async () => {
    scans.create.mockResolvedValue({ id: 'scan-1' });
    execFileMock.mockImplementation(
      (cmd: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) => {
        if (cmd === 'which') return cb(null, { stdout: '/usr/bin/trivy', stderr: '' });
        cb(null, {
          stdout: JSON.stringify({
            Results: [
              {
                Vulnerabilities: [
                  {
                    VulnerabilityID: 'CVE-1',
                    Title: 'RCE',
                    Severity: 'CRITICAL',
                    PkgName: 'openssl',
                  },
                  { VulnerabilityID: 'CVE-2', Title: 'XSS', Severity: 'HIGH', PkgName: 'react' },
                  { VulnerabilityID: 'CVE-3', Title: 'fuzz', Severity: 'Weird', PkgName: 'x' },
                ],
              },
            ],
          }),
          stderr: '',
        });
      }
    );

    await handleSecurityScan(job({ jobId: 'j1', orgId: 'org-1', serviceId: 'svc-1' }));

    expect(scans.update).toHaveBeenCalledWith({
      where: { id: 'scan-1' },
      data: expect.objectContaining({
        status: 'COMPLETED',
        summary: { critical: 1, high: 1, medium: 0, low: 0, unknown: 1 },
        findings: expect.arrayContaining([
          expect.objectContaining({ id: 'CVE-1', severity: 'CRITICAL', pkgName: 'openssl' }),
        ]),
      }),
    });
    expect(scans.create).toHaveBeenCalledWith({
      data: { orgId: 'org-1', serviceId: 'svc-1', target: '.', status: 'RUNNING' },
    });
  });

  it('marks both records failed when trivy errors', async () => {
    scans.create.mockResolvedValue({ id: 'scan-1' });
    execFileMock.mockImplementation(
      (cmd: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) => {
        if (cmd === 'which') return cb(null, { stdout: '/usr/bin/trivy', stderr: '' });
        cb(new Error('scan timeout'));
      }
    );

    await handleSecurityScan(job({ jobId: 'j1', orgId: 'org-1' }));

    expect(scans.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) })
    );
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', error: 'scan timeout' }),
      })
    );
  });
});

describe('handleCtLogCheck', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fails when the monitor is missing', async () => {
    ctLogs.findUnique.mockResolvedValue(null);
    await handleCtLogCheck(job({ jobId: 'j1', monitorId: 'm-9' }));
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ error: 'Monitor not found' }) })
    );
  });

  it('queries crt.sh and stores the certificate entries', async () => {
    ctLogs.findUnique.mockResolvedValue({ id: 'm-1', domain: 'example.com' });
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => [
        {
          sha256: 'aa',
          name_value: 'example.com',
          issuer_name: 'LE',
          not_before: 'x',
          not_after: 'y',
        },
      ],
    });

    await handleCtLogCheck(job({ jobId: 'j1', monitorId: 'm-1' }));

    expect(fetchMock).toHaveBeenCalledWith(
      'https://crt.sh/?q=example.com&output=json',
      expect.anything()
    );
    expect(ctLogs.update).toHaveBeenCalledWith({
      where: { id: 'm-1' },
      data: expect.objectContaining({
        entries: [
          expect.objectContaining({ sha256: 'aa', subjectName: 'example.com', issuerName: 'LE' }),
        ],
        lastCheckedAt: expect.any(Date),
      }),
    });
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED', progress: 100 }),
      })
    );
  });

  it('fails the job on crt.sh errors', async () => {
    ctLogs.findUnique.mockResolvedValue({ id: 'm-1', domain: 'example.com' });
    fetchMock.mockResolvedValue({ ok: false, status: 503 });

    await handleCtLogCheck(job({ jobId: 'j1', monitorId: 'm-1' }));

    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', error: expect.stringContaining('503') }),
      })
    );
  });
});

describe('handleBackupIntegrityReport', () => {
  afterEach(() => {
    delete process.env.RESTIC_PASSWORD;
  });

  it('fails both records when the target is missing', async () => {
    const { backupTargetRepository } = await import('../../repositories/backupTarget.js');
    const { backupIntegrityReportRepository } =
      await import('../../repositories/backupIntegrityReport.js');
    (backupTargetRepository as any).findUnique.mockResolvedValue(null);

    await handleBackupIntegrityReport(job({ jobId: 'j1', reportId: 'rep-1', targetId: 't-9' }));

    expect(jobs.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ error: 'Target not found' }) })
    );
    expect(backupIntegrityReportRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) })
    );
  });
});
