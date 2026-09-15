import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: false };
    next();
  },
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/rbac.js', () => ({
  requireOrg: () => (req: any, _res: any, next: any) => {
    req.orgMember = { role: 'ADMIN', orgId: req.params?.orgId ?? 'org-1' };
    next();
  },
  requireServerAccess: () => (_req: any, _res: any, next: any) => next(),
  requireServiceAccess: () => (_req: any, _res: any, next: any) => next(),
  requireCurrentOrg: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../lib/queue.js', () => ({
  jobQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../providers/registry.js', () => ({
  createProvider: vi.fn(),
  isProviderSupported: vi.fn().mockReturnValue(true),
}));

vi.mock('../services/license.js', () => ({
  checkPlanLimit: vi.fn().mockResolvedValue({ allowed: true, current: 0, limit: 10 }),
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/job.js', () => ({ jobRepository: repoMockH(['create', 'findMany']) }));
vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: repoMockH(['findUnique']),
}));
vi.mock('../repositories/provider.js', () => ({
  providerRepository: repoMockH(['findUnique', 'findMany']),
}));
vi.mock('../repositories/server.js', () => ({
  serverRepository: repoMockH(['findUnique', 'findMany', 'update', 'count', 'create', 'delete']),
}));
vi.mock('../repositories/service.js', () => ({
  serviceRepository: repoMockH([
    'findMany',
    'findUnique',
    'update',
    'count',
    'create',
    'delete',
    'findFirst',
  ]),
}));
vi.mock('../repositories/vmSnapshotSchedule.js', () => ({
  vmSnapshotScheduleRepository: repoMockH(['findMany', 'create', 'delete']),
}));

import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { jobRepository } from '../repositories/job.js';
import { vmSnapshotScheduleRepository } from '../repositories/vmSnapshotSchedule.js';
import { jobQueue } from '../lib/queue.js';
import { createProvider } from '../providers/registry.js';
import { errorHandler } from '../middleware/error.js';
import { serversRouter } from './servers.js';

const servers = serverRepository as any;
const services = serviceRepository as any;
const jobs = jobRepository as any;
const schedules = vmSnapshotScheduleRepository as any;
const queueAdd = jobQueue.add as any;
const createProv = createProvider as any;

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  app = express();
  app.use(express.json());
  app.use('/servers', serversRouter);
  app.use(errorHandler as any);
  jobs.create.mockResolvedValue({ id: 'job-1' });
});

describe('servers routes (extended)', () => {
  it('GET /org/:orgId lists servers with pagination', async () => {
    servers.findMany.mockResolvedValue([{ id: 'srv-1', name: 'pve' }]);
    servers.count.mockResolvedValue(1);

    const res = await request(app).get('/servers/org/org-1?skip=0&take=10');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ servers: [{ id: 'srv-1', name: 'pve' }], total: 1 });
  });

  it('GET /:id returns the server or 404', async () => {
    servers.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).get('/servers/srv-1')).status).toBe(404);

    servers.findUnique.mockResolvedValue({ id: 'srv-1', services: [], jobs: [] });
    expect((await request(app).get('/servers/srv-1')).status).toBe(200);
  });

  it('POST /:id/cleanup queues a disk cleanup job', async () => {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', orgId: 'org-1' });
    const res = await request(app).post('/servers/srv-1/cleanup').send({});
    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith(
      'server-disk-cleanup',
      { jobId: 'job-1', serverId: 'srv-1' },
      { attempts: 1 }
    );
  });

  it('manages VM snapshot schedules', async () => {
    schedules.findMany.mockResolvedValue([]);
    expect((await request(app).get('/servers/srv-1/snapshot-schedules')).status).toBe(200);

    schedules.create.mockResolvedValue({ id: 'sch-1' });
    const created = await request(app).post('/servers/srv-1/snapshot-schedules').send({
      vmId: 100,
      name: 'daily',
      cronExpression: '0 2 * * *',
    });
    expect(created.status).toBe(201);
    expect(schedules.create).toHaveBeenCalledWith({
      data: {
        serverId: 'srv-1',
        vmId: 100,
        name: 'daily',
        cronExpression: '0 2 * * *',
        retentionCount: 3,
      },
    });

    const del = await request(app).delete('/servers/srv-1/snapshot-schedules/sch-1');
    expect(del.status).toBe(200);
    expect(schedules.delete).toHaveBeenCalledWith({ where: { id: 'sch-1' } });
  });

  it('POST /:id/rotate-ssh-key queues the rotation', async () => {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', orgId: 'org-1' });
    const res = await request(app).post('/servers/srv-1/rotate-ssh-key').send({});
    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith(
      'server-ssh-key-rotation',
      { jobId: 'job-1', serverId: 'srv-1' },
      { attempts: 1 }
    );
  });

  it('PATCH /:id/maintenance toggles the flag', async () => {
    servers.update.mockResolvedValue({ id: 'srv-1', maintenanceMode: true });
    const res = await request(app).patch('/servers/srv-1/maintenance').send({ enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.maintenanceMode).toBe(true);
  });

  it('GET /:id/vms rejects non-Proxmox servers', async () => {
    servers.findUnique.mockResolvedValue({
      id: 'srv-1',
      name: 'cloud',
      provider: { type: 'HETZNER', credentials: {} },
    });
    const res = await request(app).get('/servers/srv-1/vms');
    expect(res.status).toBe(400);
    expect(createProv).not.toHaveBeenCalled();
  });

  it('GET /:id/vms lists adoptable VMs and excludes adopted ones', async () => {
    servers.findUnique.mockResolvedValue({
      id: 'srv-1',
      name: 'pve',
      provider: { type: 'PROXMOX', credentials: { endpoint: 'x' } },
    });
    const disconnect = vi.fn();
    createProv.mockReturnValue({
      disconnect,
      listVMs: vi.fn().mockResolvedValue([
        {
          id: '100',
          name: 'vm-a',
          status: 'running',
          type: 'qemu',
          node: 'pve',
          cpus: 4,
          maxMem: 4096 * 1024 * 1024,
        },
        {
          id: '105',
          name: 'vm-b',
          status: 'stopped',
          type: 'qemu',
          node: 'pve',
          cpus: 2,
          maxMem: 2048 * 1024 * 1024,
        },
      ]),
    });
    services.findMany.mockResolvedValue([{ vmId: 105 }]);

    const res = await request(app).get('/servers/srv-1/vms');

    expect(res.status).toBe(200);
    expect(res.body.vms).toEqual([
      expect.objectContaining({ id: '100', name: 'vm-a', cores: 4, memoryMB: 4096 }),
    ]);
    expect(disconnect).toHaveBeenCalled();
  });

  it('DELETE /:id refuses servers with services', async () => {
    servers.findUnique.mockResolvedValue({
      id: 'srv-1',
      name: 'pve',
      _count: { services: 2 },
    });
    const res = await request(app).delete('/servers/srv-1');
    expect(res.status).toBe(400);
    expect(servers.delete).not.toHaveBeenCalled();
  });

  it('DELETE /:id removes an empty server', async () => {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', name: 'pve', _count: { services: 0 } });
    const res = await request(app).delete('/servers/srv-1');
    expect(res.status).toBe(200);
    expect(servers.delete).toHaveBeenCalledWith({ where: { id: 'srv-1' } });
  });

  it('POST /:id/adopt queues adoption and marks CONNECTING', async () => {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', orgId: 'org-1' });
    servers.update.mockResolvedValue({});

    const res = await request(app).post('/servers/srv-1/adopt').send({});

    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith('adopt-server', { jobId: 'job-1', serverId: 'srv-1' });
    expect(servers.update).toHaveBeenCalledWith({
      where: { id: 'srv-1' },
      data: { status: 'CONNECTING' },
    });
  });

  it('POST /:id/harden requires a connected server', async () => {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', orgId: 'org-1', status: 'PROVISIONING' });
    expect((await request(app).post('/servers/srv-1/harden').send({})).status).toBe(400);

    servers.findUnique.mockResolvedValue({ id: 'srv-1', orgId: 'org-1', status: 'CONNECTED' });
    const res = await request(app).post('/servers/srv-1/harden').send({ playbook: 'custom' });
    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith('harden-server', {
      jobId: 'job-1',
      serverId: 'srv-1',
      playbook: 'custom',
    });
    expect(servers.update).toHaveBeenCalledWith({
      where: { id: 'srv-1' },
      data: { status: 'HARDENING' },
    });
  });

  it('GET /:id/stats returns the stored usage fields', async () => {
    servers.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).get('/servers/srv-1/stats')).status).toBe(404);

    servers.findUnique.mockResolvedValue({
      cpuCores: 8,
      memoryMB: 32768,
      diskGB: 500,
      cpuUsage: 0.3,
      memoryUsage: 0.6,
      diskUsage: 0.4,
      lastSyncAt: null,
    });
    const res = await request(app).get('/servers/srv-1/stats');
    expect(res.status).toBe(200);
    expect(res.body.stats.cpuUsage).toBe(0.3);
  });
});
