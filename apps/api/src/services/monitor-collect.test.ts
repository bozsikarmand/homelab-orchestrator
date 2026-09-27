import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/service.js', () => ({
  serviceRepository: { findMany: vi.fn() },
}));

vi.mock('../repositories/server.js', () => ({
  serverRepository: { findMany: vi.fn(), update: vi.fn().mockResolvedValue({}) },
}));

vi.mock('../repositories/serviceLog.js', () => ({
  serviceLogRepository: { count: vi.fn() },
}));

vi.mock('../repositories/provider.js', () => ({
  providerRepository: { findFirst: vi.fn() },
}));
vi.mock('../repositories/backupSchedule.js', () => ({
  backupScheduleRepository: { findFirst: vi.fn() },
}));
vi.mock('../repositories/backup.js', () => ({
  backupRepository: { findFirst: vi.fn() },
}));

vi.mock('../repositories/healthCheckResult.js', () => ({
  healthCheckResultRepository: {
    create: vi.fn((({ data }: any) => Promise.resolve({ id: 'r1', ...data })) as any),
  },
}));

vi.mock('../repositories/alert.js', () => ({
  alertRepository: { findMany: vi.fn(), create: vi.fn() },
}));
vi.mock('../repositories/alertRule.js', () => ({
  alertRuleRepository: { findMany: vi.fn(), create: vi.fn() },
}));

vi.mock('../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('./catalog.js', () => ({
  getServiceDefinition: vi.fn(),
}));

vi.mock('../providers/registry.js', () => ({
  createProvider: vi.fn(),
}));

vi.mock('./apex/common.js', () => ({
  resolveApexTargets: vi.fn(),
  runOnDb: vi.fn(),
  runOnWeb: vi.fn(),
  scpToDb: vi.fn(),
  uploadRuntimeScript: vi.fn(),
  getApexPdbName: vi.fn(),
}));

vi.mock('../lib/queue.js', () => ({
  jobQueue: {
    getWaitingCount: vi.fn(),
    getActiveCount: vi.fn(),
    getFailedCount: vi.fn(),
    getDelayedCount: vi.fn(),
  },
}));

const fsMock = vi.hoisted(() => ({
  readdir: vi.fn(),
  stat: vi.fn(),
}));

vi.mock('fs/promises', () => ({ ...fsMock, default: fsMock }));

const httpMocks = vi.hoisted(() => {
  let failNextRequest = false;
  return {
    get: vi.fn((opts: unknown, cb: (res: unknown) => void) => {
      const handlers: Record<string, (e?: any) => void> = {};
      const res = { statusCode: 200, resume: vi.fn() };
      queueMicrotask(() => {
        if (failNextRequest) {
          failNextRequest = false;
          handlers['error']?.(new Error('connect ECONNREFUSED'));
        } else {
          cb(res);
        }
      });
      return { on: (ev: string, fn: (e?: any) => void) => (handlers[ev] = fn), destroy: vi.fn() };
    }),
    failNext: () => {
      failNextRequest = true;
    },
  };
});

vi.mock('http', () => ({ default: { get: httpMocks.get } }));

const netMock = vi.hoisted(() => ({
  connect: vi.fn((opts: unknown, cb: () => void) => {
    const sock = { destroy: vi.fn(), on: vi.fn() };
    queueMicrotask(cb);
    return sock;
  }),
}));

vi.mock('net', () => ({ default: netMock }));

const tlsMock = vi.hoisted(() => ({
  connect: vi.fn((opts: unknown, cb: () => void) => {
    const sock = {
      destroy: vi.fn(),
      on: vi.fn(),
      getPeerCertificate: vi.fn(() => ({
        valid_to: new Date(Date.now() + 40 * 24 * 60 * 60 * 1000).toUTCString(),
      })),
    };
    queueMicrotask(cb);
    return sock;
  }),
}));

vi.mock('tls', () => ({ default: tlsMock }));

import { serviceRepository } from '../repositories/service.js';
import { serverRepository } from '../repositories/server.js';
import { serviceLogRepository } from '../repositories/serviceLog.js';
import { backupRepository } from '../repositories/backup.js';
import { healthCheckResultRepository } from '../repositories/healthCheckResult.js';
import { getServiceDefinition } from './catalog.js';
import { createProvider } from '../providers/registry.js';
import { resolveApexTargets, runOnDb, runOnWeb } from './apex/common.js';
import { jobQueue } from '../lib/queue.js';
import { MonitorService } from './monitor.js';

const findServices = serviceRepository.findMany as unknown as ReturnType<typeof vi.fn>;
const findServers = serverRepository.findMany as unknown as ReturnType<typeof vi.fn>;
const updateServer = serverRepository.update as unknown as ReturnType<typeof vi.fn>;
const countLogs = serviceLogRepository.count as unknown as ReturnType<typeof vi.fn>;
const findBackup = backupRepository.findFirst as unknown as ReturnType<typeof vi.fn>;
const createResult = healthCheckResultRepository.create as unknown as ReturnType<typeof vi.fn>;
const getDef = getServiceDefinition as unknown as ReturnType<typeof vi.fn>;
const createProv = createProvider as unknown as ReturnType<typeof vi.fn>;

function httpService(overrides: Record<string, unknown> = {}) {
  return {
    id: 'svc-1',
    catalogSlug: 'docker-host',
    name: 'app',
    ipAddress: '10.0.0.5',
    vmId: null,
    healthCheckPath: null,
    healthCheckPort: null,
    server: { provider: null },
    ...overrides,
  };
}

describe('MonitorService.collectAll', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findServices.mockResolvedValue([]);
    findServers.mockResolvedValue([]);
    findBackup.mockResolvedValue({ completedAt: new Date(Date.now() - 3 * 3600 * 1000) });
    fsMock.readdir.mockResolvedValue([]); // empty WAL archive -> 0 GB
    (jobQueue.getWaitingCount as any).mockResolvedValue(0);
    (jobQueue.getActiveCount as any).mockResolvedValue(0);
    (jobQueue.getFailedCount as any).mockResolvedValue(0);
    (jobQueue.getDelayedCount as any).mockResolvedValue(0);
  });

  it('probes services with HTTP health checks and persists results', async () => {
    findServices.mockResolvedValue([httpService()]);
    getDef.mockResolvedValue({
      healthCheck: { type: 'http', port: 8080, path: '/health', timeout: 5 },
    });

    const results = await new MonitorService().collectAll();

    const svc = results.find((r: any) => r.targetType === 'SERVICE' && r.targetName === 'app');
    expect(svc).toEqual(expect.objectContaining({ status: 'UP', statusCode: 200 }));
    expect(createResult).toHaveBeenCalled();
  });

  it('falls back to the Proxmox API when the direct probe fails', async () => {
    findServices.mockResolvedValue([
      httpService({ vmId: 105, server: { provider: { type: 'PROXMOX', credentials: {} } } }),
    ]);
    getDef.mockResolvedValue({ healthCheck: { type: 'http', port: 8080, timeout: 5 } });
    httpMocks.failNext();
    createProv.mockReturnValue({
      getVM: vi.fn().mockResolvedValue({ status: 'running' }),
      disconnect: vi.fn(),
    });

    const results = await new MonitorService().collectAll();

    const svc = results.find((r: any) => r.targetType === 'SERVICE');
    expect(svc?.status).toBe('UP');
    expect(createProv).toHaveBeenCalledWith('PROXMOX', {});
  });

  it('skips services without a health check definition', async () => {
    findServices.mockResolvedValue([httpService()]);
    getDef.mockResolvedValue(null);

    const results = await new MonitorService().collectAll();

    expect(results.some((r: any) => r.targetType === 'SERVICE' && r.targetName === 'app')).toBe(
      false
    );
  });

  it('runs deep APEX checks and flags degraded components', async () => {
    findServices.mockResolvedValue([httpService({ catalogSlug: 'apex', name: 'apex' })]);
    getDef.mockResolvedValue({ healthCheck: { type: 'http', port: 8080, timeout: 5 } });
    (resolveApexTargets as any).mockResolvedValue({ dbIp: '10.0.0.2', webIp: '10.0.0.3' });
    countLogs.mockResolvedValue(2);
    (runOnDb as any).mockImplementation(async (_t: unknown, cmd: string) => {
      if (cmd.includes('v$instance')) return { stdout: 'STATUS\n------------\nOPEN\n' };
      if (cmd.includes('v$session')) return { stdout: '\n\n42' };
      return { stdout: '\n12.5 100' }; // tablespace
    });
    (runOnWeb as any).mockImplementation(async (_t: unknown, cmd: string) =>
      cmd.includes('is-active')
        ? { stdout: 'inactive' } // ORDS down -> degraded
        : { stdout: 'MemoryCurrent=500\nMemoryMax=1000' }
    );

    const results = await new MonitorService().collectAll();

    const deep = results.find((r: any) => r.targetName === 'apex (deep)');
    expect(deep?.status).toBe('DEGRADED');
    expect(deep?.error).toMatch(/degraded/i);

    const alertLog = results.find((r: any) => r.targetName === 'apex (alert-log)');
    expect(alertLog?.status).toBe('DEGRADED');
    expect((alertLog as any)?.metadata.oraErrors).toBe(2);
  });

  it('collects server stats and marks high memory as degraded', async () => {
    findServers.mockResolvedValue([
      {
        id: 'srv-1',
        name: 'pve',
        provider: { type: 'PROXMOX', credentials: {} },
      },
    ]);
    createProv.mockReturnValue({
      listNodes: vi.fn().mockResolvedValue([{ id: 'node/pve' }]),
      getNodeStats: vi
        .fn()
        .mockResolvedValue({ maxCpu: 100, cpu: 10, maxMem: 100, mem: 95, maxDisk: 100, disk: 50 }),
      disconnect: vi.fn(),
    });

    const results = await new MonitorService().collectAll();

    const srv = results.find((r: any) => r.targetType === 'SERVER');
    expect(srv?.status).toBe('DEGRADED'); // 95% memory
    expect(updateServer).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'srv-1' },
        data: expect.objectContaining({ memoryUsage: 0.95, cpuUsage: 0.1 }),
      })
    );
  });

  it('reports queue depth as degraded beyond the threshold', async () => {
    (jobQueue.getWaitingCount as any).mockResolvedValue(60);
    (jobQueue.getDelayedCount as any).mockResolvedValue(5);

    const results = await new MonitorService().collectAll();

    const queue = results.find((r: any) => r.targetType === 'QUEUE');
    expect(queue).toEqual(expect.objectContaining({ status: 'DEGRADED', targetName: 'Job Queue' }));
    expect((queue as any)?.metadata.depth).toBe(65);
  });

  it('flags stale and missing backups', async () => {
    findBackup
      .mockResolvedValueOnce({ completedAt: new Date(Date.now() - 3 * 3600 * 1000) }) // fresh -> UP
      .mockResolvedValueOnce({ completedAt: new Date(Date.now() - 72 * 3600 * 1000) }) // stale -> DOWN
      .mockResolvedValueOnce(null); // missing -> DOWN, no backup found

    const results = await new MonitorService().collectAll();

    const backups = results.filter((r: any) => r.targetType === 'BACKUP');
    expect(backups.map((b: any) => b.status)).toEqual(['UP', 'DOWN', 'DOWN']);
    expect(backups[2].error).toMatch(/No backup found/);
  });

  it('checks the WAL archive size and TLS certificate expiry', async () => {
    findServices.mockResolvedValue([
      httpService({ catalogSlug: 'openbao', name: 'bao' }),
      httpService({ id: 'svc-2', catalogSlug: 'docker-host', name: 'no-tls' }),
    ]);
    getDef.mockResolvedValue(null); // no service probes — cert path only
    fsMock.readdir.mockResolvedValue([
      { name: 'segment', isDirectory: () => false, isFile: () => true },
    ]);
    fsMock.stat.mockResolvedValue({ size: 1024 });

    const results = await new MonitorService().collectAll();

    const wal = results.find((r: any) => r.targetName === 'WAL Archive');
    expect(wal?.status).toBe('UP');

    const cert = results.find((r: any) => r.targetName === 'Cert: bao');
    expect(cert?.status).toBe('UP');
    expect((cert as any)?.metadata.daysUntilExpiry).toBeGreaterThan(38);
    // docker-host has no TLS port — no cert entry
    expect(results.some((r: any) => r.targetName === 'Cert: no-tls')).toBe(false);
  });
});
