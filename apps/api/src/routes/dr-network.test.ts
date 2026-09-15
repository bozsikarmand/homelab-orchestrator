import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: false };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/rbac.js', () => ({
  requireOrg: () => (req: any, _res: any, next: any) => {
    req.orgMember = { role: 'ADMIN', orgId: req.params?.orgId ?? 'org-1' };
    next();
  },
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/drRunbookExecution.js', () => ({
  drRunbookExecutionRepository: repoMockH(['findMany', 'create', 'update']),
}));
vi.mock('../repositories/provider.js', () => ({
  providerRepository: repoMockH(['findMany']),
}));
vi.mock('../repositories/server.js', () => ({ serverRepository: repoMockH(['findMany']) }));
vi.mock('../repositories/service.js', () => ({ serviceRepository: repoMockH(['findMany']) }));

import { drRunbookExecutionRepository } from '../repositories/drRunbookExecution.js';
import { providerRepository } from '../repositories/provider.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { errorHandler } from '../middleware/error.js';
import { drRouter } from './dr.js';
import { networkRouter } from './network.js';

const dr = drRunbookExecutionRepository as any;
const providers = providerRepository as any;
const servers = serverRepository as any;
const services = serviceRepository as any;

function mount(router: express.Router, path: string) {
  const app = express();
  app.use(express.json());
  app.use(path, router);
  app.use(errorHandler as any);
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('dr runbook routes', () => {
  let app: express.Express;
  beforeEach(() => {
    app = mount(drRouter, '/dr');
  });

  it('lists executions newest first', async () => {
    dr.findMany.mockResolvedValue([{ id: 'e1' }]);
    const res = await request(app).get('/dr/executions/org-1');
    expect(res.status).toBe(200);
    expect(dr.findMany).toHaveBeenCalledWith({
      where: { orgId: 'org-1' },
      orderBy: { startedAt: 'desc' },
      take: 20,
    });
  });

  it('creates an execution with pending steps', async () => {
    dr.create.mockResolvedValue({ id: 'e1' });
    const res = await request(app)
      .post('/dr/executions/org-1')
      .send({
        name: 'failover',
        steps: [{ name: 'check' }, { name: 'promote', status: 'RUNNING' }],
      });
    expect(res.status).toBe(201);
    expect(dr.create).toHaveBeenCalledWith({
      data: {
        orgId: 'org-1',
        name: 'failover',
        status: 'PENDING',
        steps: [
          { name: 'check', status: 'PENDING' },
          { name: 'promote', status: 'RUNNING' },
        ],
        triggeredById: 'user-1',
      },
    });
  });

  it('stamps completedAt on terminal statuses', async () => {
    dr.update.mockResolvedValue({ id: 'e1', status: 'COMPLETED' });
    const res = await request(app)
      .patch('/dr/executions/org-1/e1')
      .send({ status: 'COMPLETED', summary: 'all good' });
    expect(res.status).toBe(200);
    expect(dr.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: expect.objectContaining({ status: 'COMPLETED', completedAt: expect.any(Date) }),
    });
  });
});

describe('network topology route', () => {
  let app: express.Express;
  beforeEach(() => {
    app = mount(networkRouter, '/network');
  });

  it('builds provider/server/service nodes with relationship edges', async () => {
    providers.findMany.mockResolvedValue([
      { id: 'p1', name: 'pve', type: 'PROXMOX', region: 'eu', providerGroup: null },
    ]);
    servers.findMany.mockResolvedValue([
      { id: 'srv-1', name: 'node1', ipAddress: '10.0.0.2', providerId: 'p1', status: 'READY' },
    ]);
    services.findMany.mockResolvedValue([
      {
        id: 'svc-1',
        name: 'app',
        catalogSlug: 'app',
        serverId: 'srv-1',
        ipAddress: '10.0.0.10',
        status: 'RUNNING',
        dependsOn: ['svc-0'],
      },
    ]);

    const res = await request(app).get('/network/topology/org-1');

    expect(res.status).toBe(200);
    expect(res.body.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'p1', type: 'provider' }),
        expect.objectContaining({ id: 'srv-1', type: 'server' }),
        expect.objectContaining({ id: 'svc-1', type: 'service' }),
        expect.objectContaining({ id: 'cloudflare', type: 'gateway' }),
      ])
    );
    expect(res.body.edges).toEqual(
      expect.arrayContaining([
        { from: 'p1', to: 'srv-1', label: 'hosts' },
        { from: 'srv-1', to: 'svc-1', label: 'runs' },
        { from: 'svc-0', to: 'svc-1', label: 'depends' },
        { from: 'cloudflare', to: 'svc-1', label: 'ingress' },
      ])
    );
  });

  it('omits the gateway for game-server-like catalogs', async () => {
    providers.findMany.mockResolvedValue([]);
    servers.findMany.mockResolvedValue([]);
    services.findMany.mockResolvedValue([
      {
        id: 'mc',
        name: 'minecraft',
        catalogSlug: 'game-server',
        serverId: null,
        ipAddress: null,
        status: 'RUNNING',
        dependsOn: [],
      },
    ]);

    const res = await request(app).get('/network/topology/org-1');

    expect(res.body.nodes).toHaveLength(1);
    expect(res.body.nodes[0].type).toBe('service');
  });
});
