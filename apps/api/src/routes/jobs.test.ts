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
}));

vi.mock('../lib/queue.js', () => ({
  jobQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/job.js', () => ({
  jobRepository: repoMockH(['findMany', 'count', 'findUnique', 'update', 'create']),
}));
vi.mock('../repositories/jobLog.js', () => ({ jobLogRepository: repoMockH(['findMany']) }));
vi.mock('../repositories/server.js', () => ({ serverRepository: repoMockH(['findMany']) }));
vi.mock('../repositories/service.js', () => ({ serviceRepository: repoMockH(['findMany']) }));

import { jobRepository } from '../repositories/job.js';
import { jobLogRepository } from '../repositories/jobLog.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { jobQueue } from '../lib/queue.js';
import { errorHandler } from '../middleware/error.js';
import { jobsRouter } from './jobs.js';

const jobs = jobRepository as any;
const logs = jobLogRepository as any;
const servers = serverRepository as any;
const services = serviceRepository as any;
const queueAdd = jobQueue.add as any;

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  app = express();
  app.use(express.json());
  app.use('/jobs', jobsRouter);
  app.use(errorHandler as any);
});

describe('jobs routes', () => {
  it('GET /:orgId filters and attaches server/service names', async () => {
    jobs.findMany.mockResolvedValue([
      {
        id: 'j1',
        orgId: 'org-1',
        type: 'DEPLOY_SERVICE',
        status: 'COMPLETED',
        serverId: 'srv-1',
        serviceId: 'svc-1',
      },
      {
        id: 'j2',
        orgId: 'org-1',
        type: 'HARDEN_SERVER',
        status: 'FAILED',
        serverId: null,
        serviceId: null,
      },
    ]);
    jobs.count.mockResolvedValue(2);
    servers.findMany.mockResolvedValue([{ id: 'srv-1', name: 'pve' }]);
    services.findMany.mockResolvedValue([{ id: 'svc-1', name: 'app', catalogSlug: 'app' }]);

    const res = await request(app).get('/jobs/org-1?status=COMPLETED&type=DEPLOY_SERVICE');

    expect(res.status).toBe(200);
    expect(jobs.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: 'org-1', status: 'COMPLETED', type: 'DEPLOY_SERVICE' },
      })
    );
    expect(res.body.jobs[0]).toEqual(
      expect.objectContaining({
        server: { id: 'srv-1', name: 'pve' },
        service: { id: 'svc-1', name: 'app', catalogSlug: 'app' },
      })
    );
    expect(res.body.jobs[1].server).toBeNull();
    expect(res.body.pagination.total).toBe(2);
  });

  it('GET /:orgId/:id 404s for jobs outside the org', async () => {
    jobs.findUnique.mockResolvedValue({ id: 'j1', orgId: 'other-org' });
    expect((await request(app).get('/jobs/org-1/j1')).status).toBe(404);

    jobs.findUnique.mockResolvedValue({ id: 'j1', orgId: 'org-1', server: {}, service: {} });
    expect((await request(app).get('/jobs/org-1/j1')).status).toBe(200);
  });

  it('GET /:orgId/:id/logs pages by id with a 1000-line cap', async () => {
    jobs.findUnique.mockResolvedValue({ id: 'j1', orgId: 'org-1' });
    logs.findMany.mockResolvedValue([{ id: 'l1', level: 'INFO', message: 'ok' }]);

    const res = await request(app).get('/jobs/org-1/j1/logs?after=l0');

    expect(res.status).toBe(200);
    expect(logs.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { jobId: 'j1', id: { gt: 'l0' } }, take: 1000 })
    );
  });

  it('POST /:orgId/:id/cancel guards on status', async () => {
    jobs.findUnique.mockResolvedValue({ id: 'j1', orgId: 'org-1', status: 'COMPLETED' });
    expect((await request(app).post('/jobs/org-1/j1/cancel').send({})).status).toBe(400);

    jobs.findUnique.mockResolvedValue({ id: 'j1', orgId: 'org-1', status: 'RUNNING' });
    jobs.update.mockResolvedValue({});
    const res = await request(app).post('/jobs/org-1/j1/cancel').send({});
    expect(res.status).toBe(200);
    expect(jobs.update).toHaveBeenCalledWith({
      where: { id: 'j1' },
      data: { status: 'CANCELLED', completedAt: expect.any(Date) },
    });
  });

  it('POST /:orgId/:id/retry enqueues with a kebab-case queue name', async () => {
    jobs.findUnique.mockResolvedValue({ id: 'j1', orgId: 'org-1', status: 'RUNNING' });
    expect((await request(app).post('/jobs/org-1/j1/retry').send({})).status).toBe(400);

    jobs.findUnique.mockResolvedValue({
      id: 'j1',
      orgId: 'org-1',
      status: 'FAILED',
      type: 'HARDEN_SERVER',
      serverId: 'srv-1',
      serviceId: null,
      payload: { playbook: 'proxmox' },
    });
    jobs.create.mockResolvedValue({ id: 'j2' });

    const res = await request(app).post('/jobs/org-1/j1/retry').send({});

    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith('harden-server', { playbook: 'proxmox', jobId: 'j2' });
    expect(res.body.jobId).toBe('j2');
  });
});
