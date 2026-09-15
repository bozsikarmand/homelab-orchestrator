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

vi.mock('../../repositories/server.js', () => ({
  serverRepository: repoMockH(['findUnique', 'update']),
}));
vi.mock('../../repositories/job.js', () => ({
  jobRepository: repoMockH(['update']),
}));
vi.mock('../../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findUnique']),
}));
vi.mock('../../repositories/configDriftReport.js', () => ({
  configDriftReportRepository: repoMockH(['create']),
}));

const createProviderMock = vi.hoisted(() => vi.fn());
vi.mock('../../providers/registry.js', () => ({
  createProvider: createProviderMock,
}));

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock }));

import { serverRepository } from '../../repositories/server.js';
import { jobRepository } from '../../repositories/job.js';
import { serviceRepository } from '../../repositories/service.js';
import { configDriftReportRepository } from '../../repositories/configDriftReport.js';
import { handleAdoptServer } from './adopt-server.js';
import { handleConfigDriftScan } from './config-drift-scan.js';
import { handleServerSshKeyRotation } from './server-ssh-key-rotation.js';

const servers = serverRepository as any;
const jobs = jobRepository as any;
const services = serviceRepository as any;
const driftReports = configDriftReportRepository as any;
const createProv = createProviderMock as any;

const job = (data: Record<string, unknown>): any => ({ data });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('handleAdoptServer', () => {
  const server = {
    id: 'srv-1',
    name: 'pve',
    ipAddress: '10.0.0.2',
    provider: { type: 'PROXMOX', credentials: {} },
  };

  it('throws for unknown servers', async () => {
    servers.findUnique.mockResolvedValue(null);
    await expect(handleAdoptServer(job({ jobId: 'j1', serverId: 'srv-9' }))).rejects.toThrow(
      /Server not found/
    );
  });

  it('marks the server ERROR when the provider connection fails', async () => {
    servers.findUnique.mockResolvedValue(server);
    createProv.mockReturnValue({
      testConnection: vi
        .fn()
        .mockResolvedValue({ success: false, message: 'PROXMOX_CONNECTION_FAILED' }),
      disconnect: vi.fn(),
    });

    await expect(handleAdoptServer(job({ jobId: 'j1', serverId: 'srv-1' }))).rejects.toThrow(
      /connection failed/
    );
    expect(servers.update).toHaveBeenCalledWith({
      where: { id: 'srv-1' },
      data: { status: 'ERROR' },
    });
  });

  it('collects node stats and marks the server READY', async () => {
    servers.findUnique.mockResolvedValue(server);
    createProv.mockReturnValue({
      testConnection: vi.fn().mockResolvedValue({ success: true, message: 'PROXMOX_CONNECTED' }),
      listNodes: vi.fn().mockResolvedValue([
        { id: 'node/other', name: 'other' },
        { id: 'node/pve', name: 'pve' },
      ]),
      getNodeStats: vi.fn().mockResolvedValue({
        cpu: 0.1,
        maxCpu: 16,
        mem: 4 * 1024 ** 3,
        maxMem: 32 * 1024 ** 3,
        disk: 100 * 1024 ** 3,
        maxDisk: 500 * 1024 ** 3,
        uptime: 5,
      }),
      disconnect: vi.fn(),
    });

    await handleAdoptServer(job({ jobId: 'j1', serverId: 'srv-1' }));

    // name-matched node supplies the stats; MB/GB conversion applied
    expect(servers.update).toHaveBeenCalledWith({
      where: { id: 'srv-1' },
      data: expect.objectContaining({
        cpuCores: 16,
        memoryMB: 32768,
        diskGB: 500,
        memoryUsage: 0.125,
      }),
    });
    expect(servers.update).toHaveBeenLastCalledWith({
      where: { id: 'srv-1' },
      data: { status: 'READY' },
    });
  });

  it('still marks READY when node stats cannot be fetched', async () => {
    servers.findUnique.mockResolvedValue(server);
    createProv.mockReturnValue({
      testConnection: vi.fn().mockResolvedValue({ success: true, message: 'ok' }),
      listNodes: vi.fn().mockRejectedValue(new Error('api down')),
      disconnect: vi.fn(),
    });

    await handleAdoptServer(job({ jobId: 'j1', serverId: 'srv-1' }));

    expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('api down'));
    expect(servers.update).toHaveBeenLastCalledWith({
      where: { id: 'srv-1' },
      data: { status: 'READY' },
    });
    expect(
      servers.update.mock.calls.filter((c: any[]) => c[0].data.status === 'READY')
    ).toHaveLength(1);
  });
});

describe('handleConfigDriftScan', () => {
  it('marks the job failed when the service is missing', async () => {
    services.findUnique.mockResolvedValue(null);

    await handleConfigDriftScan(job({ jobId: 'j1', serviceId: 'svc-9' }));

    expect(jobs.update).toHaveBeenLastCalledWith({
      where: { id: 'j1' },
      data: expect.objectContaining({ status: 'FAILED' }),
    });
  });

  it('reports no drift for configs without numeric replicas', async () => {
    services.findUnique.mockResolvedValue({ config: { image: 'nginx', tier: 'pro' } });
    driftReports.create.mockResolvedValue({ id: 'report-1' });

    const j = job({ jobId: 'j1', serviceId: 'svc-1' });
    await handleConfigDriftScan(j);

    expect(driftReports.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ serviceId: 'svc-1', driftDetected: false, diffs: [] }),
    });
    expect(jobs.update).toHaveBeenLastCalledWith({
      where: { id: 'j1' },
      data: expect.objectContaining({ status: 'COMPLETED', progress: 100 }),
    });
    expect(j.data.reportId).toBe('report-1');
  });

  it('detects the simulated replicas drift', async () => {
    services.findUnique.mockResolvedValue({ config: { replicas: 2 } });
    driftReports.create.mockResolvedValue({ id: 'report-2' });

    await handleConfigDriftScan(job({ jobId: 'j1', serviceId: 'svc-1' }));

    const { driftDetected, diffs, expectedHash, actualHash } =
      driftReports.create.mock.calls[0][0].data;
    expect(driftDetected).toBe(true);
    expect(diffs).toEqual([{ path: 'replicas', expected: 2, actual: 3 }]);
    expect(expectedHash).not.toBe(actualHash);
  });
});

describe('handleServerSshKeyRotation', () => {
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
        cb(error, { stdout: '', stderr: '' });
      }
    );
  }

  it('fails the job when the server or IP is missing', async () => {
    servers.findUnique.mockResolvedValueOnce(null);
    await handleServerSshKeyRotation(job({ jobId: 'j1', serverId: 'srv-9' }));
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', error: 'Server or IP not found' }),
      })
    );

    servers.findUnique.mockResolvedValueOnce({ id: 'srv-1', ipAddress: null });
    await handleServerSshKeyRotation(job({ jobId: 'j1', serverId: 'srv-1' }));
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED' }),
      })
    );
  });

  it('generates, uploads and installs a new key', async () => {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', ipAddress: '10.0.0.2/24' });
    primeExec();

    await handleServerSshKeyRotation(job({ jobId: 'j1', serverId: 'srv-1' }));

    const commands = execFileMock.mock.calls.map((c) => [c[0], ...c[1]]);
    expect(commands[0][0]).toBe('mkdir');
    expect(commands[1].slice(0, 5)).toEqual(['ssh-keygen', '-t', 'rsa', '-b', '4096']);
    // CIDR suffix stripped for the scp/ssh targets
    expect(commands[2][0]).toBe('scp');
    expect(commands[2]).toContain('root@10.0.0.2:/tmp/homelab-key-srv-1.pub');
    expect(commands[3][0]).toBe('ssh');
    expect(commands[3][commands[3].length - 1]).toContain('authorized_keys');
    expect(loggerMock.warn).toHaveBeenCalledWith(expect.stringContaining('remove the old'));
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'COMPLETED',
          result: { keyPath: '/tmp/homelab-ssh-keys/srv-1/id_rsa' },
        }),
      })
    );
  });

  it('fails the job when key generation errors', async () => {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', ipAddress: '10.0.0.2' });
    primeExec(new Error('disk full'));

    await handleServerSshKeyRotation(job({ jobId: 'j1', serverId: 'srv-1' }));

    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', error: 'disk full' }),
      })
    );
  });
});
