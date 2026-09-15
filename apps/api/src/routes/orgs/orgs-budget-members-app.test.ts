import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express, { Router } from 'express';

vi.mock('../../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: false };
    next();
  },
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../middleware/rbac.js', () => ({
  requireOrg: () => (req: any, _res: any, next: any) => {
    req.orgMember = { role: 'ADMIN', orgId: req.params?.orgId ?? 'org-1' };
    next();
  },
  requireServiceAccess: () => (_req: any, _res: any, next: any) => next(),
  requireServerAccess: () => (_req: any, _res: any, next: any) => next(),
  requireCurrentOrg: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../middleware/feature.js', () => ({
  requireFeature: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('../../lib/prisma.js', () => ({
  prisma: { $queryRaw: vi.fn(), $transaction: vi.fn() },
}));

vi.mock('../../lib/queue.js', () => ({
  jobQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../services/config.js', () => ({
  getConfigService: vi.fn(),
  encryptAsync: vi.fn(),
  decryptAsync: vi.fn(),
  ConfigService: class {},
}));

vi.mock('../../services/secrets-manager.js', () => ({
  getSecretsManager: vi.fn(),
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../../repositories/job.js', () => ({ jobRepository: repoMockH(['create', 'findMany']) }));
vi.mock('../../repositories/orgMember.js', () => ({
  orgMemberRepository: repoMockH(['findMany', 'count', 'findUnique', 'create']),
}));
vi.mock('../../repositories/organization.js', () => ({
  organizationRepository: repoMockH(['findMany', 'findUnique', 'update', 'count']),
  createOrganizationWithOwner: vi.fn(),
  deleteOrganizationWithDependencies: vi.fn(),
}));
vi.mock('../../repositories/server.js', () => ({ serverRepository: repoMockH(['findMany']) }));
vi.mock('../../repositories/service.js', () => ({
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
vi.mock('../../repositories/user.js', () => ({ userRepository: repoMockH(['findUnique']) }));
vi.mock('../../repositories/team.js', () => ({ teamRepository: repoMockH(['findMany']) }));
vi.mock('../../repositories/teamQuota.js', () => ({
  teamQuotaRepository: repoMockH(['findUnique']),
}));
vi.mock('../../repositories/ldapDirectoryConfig.js', () => ({
  ldapDirectoryConfigRepository: repoMockH(['findUnique']),
}));

import { organizationRepository } from '../../repositories/organization.js';
import { serverRepository } from '../../repositories/server.js';
import { serviceRepository } from '../../repositories/service.js';
import { orgMemberRepository } from '../../repositories/orgMember.js';
import { userRepository } from '../../repositories/user.js';
import { teamRepository } from '../../repositories/team.js';
import { teamQuotaRepository } from '../../repositories/teamQuota.js';
import { jobRepository } from '../../repositories/job.js';
import { jobQueue } from '../../lib/queue.js';
import { errorHandler } from '../../middleware/error.js';
import { registerBudgetRoutes } from './budget.js';
import { registerMembersRoutes } from './members.js';
import { coreAppRouter } from '../services/core-app.js';

const orgs = organizationRepository as any;
const servers = serverRepository as any;
const services = serviceRepository as any;
const members = orgMemberRepository as any;
const users = userRepository as any;
const teams = teamRepository as any;
const quotas = teamQuotaRepository as any;
const jobs = jobRepository as any;
const queueAdd = jobQueue.add as any;

function mount(register: (r: Router) => void, path: string) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN' };
    next();
  });
  const router = Router({ mergeParams: true });
  register(router as any);
  app.use(path, router);
  app.use(errorHandler as any);
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  jobs.create.mockResolvedValue({ id: 'job-1' });
});

describe('orgs budget routes', () => {
  let app: express.Express;
  beforeEach(() => {
    app = mount(registerBudgetRoutes, '/');
  });

  it('PATCH /:orgId/budget stores the monthly budget', async () => {
    orgs.update.mockResolvedValue({ id: 'org-1', monthlyBudget: 200, budgetCurrency: 'EUR' });
    const res = await request(app)
      .patch('/org-1/budget')
      .send({ monthlyBudget: 200, budgetCurrency: 'EUR' });
    expect(res.status).toBe(200);
    expect(orgs.update).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      data: { monthlyBudget: 200, budgetCurrency: 'EUR' },
      select: { id: true, monthlyBudget: true, budgetCurrency: true },
    });
  });

  it('GET /:orgId/budget computes current spend in the budget currency only', async () => {
    orgs.findUnique.mockResolvedValue({ monthlyBudget: 100, budgetCurrency: 'EUR' });
    servers.findMany.mockResolvedValue([
      { costPerHour: 0.1, costCurrency: 'EUR', status: 'CONNECTED' },
      { costPerHour: 1, costCurrency: 'EUR', status: 'PROVISIONING' }, // not connected -> excluded
      { costPerHour: 5, costCurrency: 'USD', status: 'CONNECTED' }, // other currency -> excluded
    ]);
    services.findMany.mockResolvedValue([
      { monthlyCost: 30, costCurrency: 'EUR' },
      { monthlyCost: 99, costCurrency: 'USD' },
    ]);

    const res = await request(app).get('/org-1/budget');

    expect(res.status).toBe(200);
    expect(res.body.currentSpend).toBeCloseTo(73 + 30);
    expect(res.body.overBudget).toBe(true); // 103 > 100
  });

  it('GET /:orgId/costs-by-tag buckets running services by tag', async () => {
    services.findMany.mockResolvedValue([
      { tags: ['prod', 'db'], monthlyCost: 40, costCurrency: 'EUR' },
      { tags: [], monthlyCost: 10, costCurrency: 'EUR' },
    ]);

    const res = await request(app).get('/org-1/costs-by-tag');

    expect(res.status).toBe(200);
    // sorted by amount desc, rounded to cents
    expect(res.body.tags).toEqual([
      { tag: 'prod', amount: 40, currency: 'EUR', services: 1 },
      { tag: 'db', amount: 40, currency: 'EUR', services: 1 },
      { tag: 'untagged', amount: 10, currency: 'EUR', services: 1 },
    ]);
    expect(res.body.total).toBe(90);
  });
});

describe('orgs members routes', () => {
  let app: express.Express;
  beforeEach(() => {
    app = mount(registerMembersRoutes, '/');
  });

  it('GET /:orgId/members lists with pagination', async () => {
    members.findMany.mockResolvedValue([{ id: 'm1', role: 'ADMIN', user: { email: 'a@b.c' } }]);
    members.count.mockResolvedValue(1);
    const res = await request(app).get('/org-1/members');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
  });

  it('POST /:orgId/members adds an existing user once', async () => {
    users.findUnique.mockResolvedValueOnce(null);
    expect(
      (await request(app).post('/org-1/members').send({ email: 'nobody@x.dev', role: 'MEMBER' }))
        .status
    ).toBe(404);

    users.findUnique.mockResolvedValue({ id: 'user-9' });
    members.findUnique.mockResolvedValueOnce({ id: 'm-existing' });
    expect(
      (await request(app).post('/org-1/members').send({ email: 'a@b.co', role: 'MEMBER' })).status
    ).toBe(400);

    members.findUnique.mockResolvedValueOnce(null);
    members.create.mockResolvedValue({ id: 'm9', role: 'VIEWER', user: { email: 'a@b.co' } });
    const res = await request(app).post('/org-1/members').send({ email: 'a@b.co', role: 'VIEWER' });
    expect(res.status).toBe(201);
    expect(members.create).toHaveBeenCalledWith({
      data: { orgId: 'org-1', userId: 'user-9', role: 'VIEWER' },
      include: { user: { select: { id: true, email: true, name: true } } },
    });
  });

  it('lists teams with members and quota', async () => {
    teams.findMany.mockResolvedValue([{ id: 't1', name: 'platform' }]);
    const res = await request(app).get('/org-1/teams');
    expect(res.status).toBe(200);
    expect(res.body.teams).toHaveLength(1);

    quotas.findUnique.mockResolvedValue({ teamId: 't1', maxServices: 5 });
    expect((await request(app).get('/org-1/teams/t1/quota')).body.quota.maxServices).toBe(5);
  });
});

describe('service core-app routes', () => {
  let app: express.Express;
  beforeEach(() => {
    const server = express();
    server.use(express.json());
    server.use((req: any, _res: any, next: any) => {
      req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN' };
      next();
    });
    // simulate the core router mounting with :id param
    server.use('/:id/app', coreAppRouter);
    server.use(errorHandler as any);
    app = server;
  });

  function primeAppService(config: Record<string, unknown> | null) {
    services.findUnique.mockResolvedValue({
      id: 'svc-1',
      orgId: 'org-1',
      serverId: 'srv-1',
      catalogSlug: 'app',
      config,
    });
  }

  it('redeploy and rollback only apply to git apps', async () => {
    services.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).post('/svc-1/app/redeploy').send({})).status).toBe(404);

    services.findUnique.mockResolvedValue({ id: 'svc-1', catalogSlug: 'postgres', config: {} });
    expect((await request(app).post('/svc-1/app/redeploy').send({})).status).toBe(400);
    expect((await request(app).post('/svc-1/app/rollback').send({})).status).toBe(400);
  });

  it('redeploy queues a deploy job with the service config', async () => {
    primeAppService({ image: 'nginx' });
    const res = await request(app).post('/svc-1/app/redeploy').send({});
    expect(res.status).toBe(202);
    expect(queueAdd).toHaveBeenCalledWith(
      'deploy-service',
      expect.objectContaining({
        serviceId: 'svc-1',
        catalogSlug: 'app',
        config: { image: 'nginx' },
      }),
      { attempts: 1 }
    );
  });

  it('rollback queues an app-rollback job', async () => {
    primeAppService({});
    const res = await request(app).post('/svc-1/app/rollback').send({});
    expect(res.status).toBe(202);
    expect(queueAdd).toHaveBeenCalledWith(
      'app-rollback',
      { jobId: 'job-1', serviceId: 'svc-1' },
      { attempts: 1 }
    );
  });

  it('GET /webhook lazily creates and persists the secret', async () => {
    primeAppService(null);
    services.update.mockResolvedValue({});
    const res = await request(app).get('/svc-1/app/webhook');
    expect(res.status).toBe(200);
    expect(res.body.path).toMatch(/^\/api\/webhooks\/git\/svc-1\?token=[a-f0-9]{48}$/);
    expect(services.update).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { config: { webhook_secret: expect.stringMatching(/^[a-f0-9]{48}$/) } },
    });

    // second call reuses the stored secret
    services.update.mockClear();
    primeAppService({ webhook_secret: 'abc' });
    const again = await request(app).get('/svc-1/app/webhook');
    expect(again.body.path).toContain('token=abc');
    expect(services.update).not.toHaveBeenCalled();
  });

  it('POST /webhook/regenerate rotates the secret', async () => {
    primeAppService({ webhook_secret: 'old' });
    services.update.mockResolvedValue({});
    const res = await request(app).post('/svc-1/app/webhook/regenerate').send({});
    expect(res.status).toBe(200);
    expect(res.body.path).toMatch(/token=(?!old)[a-f0-9]{48}$/);
    expect(services.update).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { config: { webhook_secret: expect.stringMatching(/^[a-f0-9]{48}$/) } },
    });
  });
});
