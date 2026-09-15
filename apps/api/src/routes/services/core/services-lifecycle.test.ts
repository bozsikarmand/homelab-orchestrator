import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express, { Router } from 'express';

vi.mock('../../../middleware/rbac.js', () => ({
  requireOrg: () => (_req: any, _res: any, next: any) => next(),
  requireServiceAccess: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../services/config.js', () => ({
  decryptAsync: vi.fn(),
  getConfigService: vi.fn(),
  ConfigService: class {},
}));

vi.mock('../../../services/secrets-manager.js', () => ({
  getSecretsManager: vi.fn(),
}));

vi.mock('../../../providers/registry.js', () => ({
  createProvider: vi.fn(),
}));

const checkPlanLimitMock = vi.hoisted(() => vi.fn());

vi.mock('../../../services/license.js', () => ({
  checkPlanLimit: checkPlanLimitMock,
}));

vi.mock('../../../lib/queue.js', () => ({
  jobQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, readFileSync: vi.fn(), unlinkSync: vi.fn() };
});

vi.mock('ssh2', () => ({
  Client: vi.fn(function () {
    return {};
  }),
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../../../repositories/service.js', () => ({
  serviceRepository: repoMockH([
    'findUnique',
    'findMany',
    'update',
    'count',
    'create',
    'delete',
    'findFirst',
  ]),
}));
vi.mock('../../../repositories/server.js', () => ({
  serverRepository: repoMockH(['findUnique', 'findMany', 'update']),
}));
vi.mock('../../../repositories/orgMember.js', () => ({
  orgMemberRepository: repoMockH(['findUnique']),
}));
vi.mock('../../../repositories/job.js', () => ({
  jobRepository: repoMockH(['create', 'findMany', 'findUnique']),
}));
vi.mock('../../../repositories/healthCheckResult.js', () => ({
  healthCheckResultRepository: repoMockH(['findMany', 'create']),
}));
vi.mock('../../../repositories/gitBuildStatus.js', () => ({
  gitBuildStatusRepository: repoMockH(['findMany', 'create', 'update']),
}));
vi.mock('../../../repositories/configDriftReport.js', () => ({
  configDriftReportRepository: repoMockH(['findMany', 'create']),
}));
vi.mock('../../../repositories/serviceSlo.js', () => ({
  serviceSloRepository: repoMockH(['findUnique', 'upsert']),
}));
vi.mock('../../../repositories/vulnerabilityReport.js', () => ({
  vulnerabilityReportRepository: repoMockH(['findMany', 'create']),
}));
vi.mock('../../../repositories/tfStateSnapshot.js', () => ({
  tfStateSnapshotRepository: repoMockH(['findMany', 'create', 'update']),
}));
vi.mock('../../../repositories/serviceMeshPolicy.js', () => ({
  serviceMeshPolicyRepository: repoMockH(['findUnique', 'upsert']),
}));
vi.mock('../../../repositories/serviceVersion.js', () => ({
  serviceVersionRepository: repoMockH(['findMany', 'create', 'findFirst']),
}));
vi.mock('../../../repositories/serviceCredentialVersion.js', () => ({
  serviceCredentialVersionRepository: repoMockH(['findMany', 'create']),
}));

import { serviceRepository } from '../../../repositories/service.js';
import { serverRepository } from '../../../repositories/server.js';
import { orgMemberRepository } from '../../../repositories/orgMember.js';
import { checkPlanLimit } from '../../../services/license.js';
import { serviceVersionRepository } from '../../../repositories/serviceVersion.js';
import { jobRepository } from '../../../repositories/job.js';
import { decryptAsync } from '../../../services/config.js';
import { getSecretsManager } from '../../../services/secrets-manager.js';
import { jobQueue } from '../../../lib/queue.js';
import { errorHandler } from '../../../middleware/error.js';
import { registerLifecycleRoutes } from './lifecycle.js';

const svc = serviceRepository as any;
const versions = serviceVersionRepository as any;
const jobs = jobRepository as any;
const decrypt = decryptAsync as any;
const getSecrets = getSecretsManager as any;
const queueAdd = jobQueue.add as any;
const servers = serverRepository as any;
const orgMembers = orgMemberRepository as any;
const planLimit = checkPlanLimit as unknown as ReturnType<typeof vi.fn>;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN' };
    next();
  });
  const core = Router({ mergeParams: false });
  registerLifecycleRoutes(core as any);
  app.use('/', core);
  app.use(errorHandler as any);
  return app;
}

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  app = buildApp();
  jobs.create.mockResolvedValue({ id: 'job-1' });
  planLimit.mockResolvedValue({ allowed: true, current: 1, limit: 10 });
  orgMembers.findUnique.mockResolvedValue({ role: 'MEMBER' });
});

describe('service core lifecycle routes', () => {
  it('GET /:id/versions lists config snapshots', async () => {
    versions.findMany.mockResolvedValue([{ id: 'v1', config: { a: 1 } }]);
    const res = await request(app).get('/svc-1/versions');
    expect(res.status).toBe(200);
    expect(res.body.versions).toHaveLength(1);
  });

  it('POST /:id/versions snapshots the current config', async () => {
    svc.findUnique.mockResolvedValue({ config: { image: 'nginx' } });
    versions.create.mockResolvedValue({ id: 'v2', createdAt: new Date().toISOString() });
    const res = await request(app).post('/svc-1/versions').send({});
    expect(res.status).toBe(200);
    expect(versions.create).toHaveBeenCalledWith({
      data: { serviceId: 'svc-1', config: { image: 'nginx' }, createdById: 'user-1' },
    });
  });

  it('POST /:id/versions 404s for unknown services', async () => {
    svc.findUnique.mockResolvedValue(null);
    const res = await request(app).post('/svc-1/versions').send({});
    expect(res.status).toBe(404);
  });

  it('POST /:id/rollback restores a version and queues a redeploy', async () => {
    svc.findUnique.mockResolvedValue({ id: 'svc-1', orgId: 'org-1', catalogSlug: 'app' });
    versions.findFirst.mockResolvedValue({ id: 'v1', config: { old: true } });
    svc.update.mockResolvedValue({});

    const res = await request(app).post('/svc-1/rollback/v1').send({});

    expect(res.status).toBe(200);
    expect(svc.update).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { config: { old: true } },
    });
    expect(queueAdd).toHaveBeenCalledWith(
      'deploy-service',
      expect.objectContaining({ serviceId: 'svc-1', catalogSlug: 'app' })
    );
  });

  it('POST /:id/rollback 404s when the version belongs to another service', async () => {
    svc.findUnique.mockResolvedValue({ id: 'svc-1' });
    versions.findFirst.mockResolvedValue(null);
    const res = await request(app).post('/svc-1/rollback/v9').send({});
    expect(res.status).toBe(404);
  });

  it('PATCH /:id/tags normalizes tags', async () => {
    svc.update.mockResolvedValue({ id: 'svc-1', tags: ['prod', 'db'] });
    const res = await request(app)
      .patch('/svc-1/tags')
      .send({ tags: [' Prod ', 'DB', ''] });
    expect(res.status).toBe(200);
    expect(svc.update).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { tags: ['prod', 'db'] },
    });
  });

  it('GET /org/:orgId paginates and maps the active job', async () => {
    svc.findMany.mockResolvedValue([
      {
        id: 'svc-1',
        name: 'app',
        jobs: [{ id: 'job-9', status: 'RUNNING', type: 'DEPLOY_SERVICE' }],
      },
    ]);
    svc.count.mockResolvedValue(1);

    const res = await request(app).get('/org/org-1?skip=0&take=10&tag=Prod');

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.services[0].activeJobId).toBe('job-9');
    expect(res.body.services[0].jobs).toBeUndefined();
    expect(svc.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ orgId: 'org-1', tags: { has: 'prod' } }),
      })
    );
  });

  it('GET /:id returns the service or 404', async () => {
    svc.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).get('/svc-1')).status).toBe(404);

    svc.findUnique.mockResolvedValue({ id: 'svc-1', server: {}, jobs: [] });
    const res = await request(app).get('/svc-1');
    expect(res.status).toBe(200);
    expect(res.body.service.id).toBe('svc-1');
  });

  it('GET /:id/credentials decrypts openbao services locally', async () => {
    svc.findUnique.mockResolvedValue({
      catalogSlug: 'openbao',
      credentials: 'transit:abc',
      secretsBackend: null,
    });
    decrypt.mockResolvedValue(JSON.stringify({ root_token: 'tok' }));

    const res = await request(app).get('/svc-1/credentials');

    expect(res.status).toBe(200);
    expect(res.body.credentials).toEqual({ root_token: 'tok' });
    expect(decrypt).toHaveBeenCalledWith('transit:abc');
  });

  it('GET /:id/credentials splits post-deploy secrets for external backends', async () => {
    svc.findUnique.mockResolvedValue({
      catalogSlug: 'postgres',
      credentials: null,
      secretsBackend: 'openbao',
    });
    getSecrets.mockResolvedValue({
      readServiceSecrets: vi.fn().mockResolvedValue({
        db_password: 'pw',
        _postdeploy_connection: JSON.stringify({ host: '10.0.0.2' }),
      }),
    });

    const res = await request(app).get('/svc-1/credentials');

    expect(res.status).toBe(200);
    expect(res.body.credentials).toEqual({
      connection: { host: '10.0.0.2' },
      _passwords: { db_password: 'pw' },
    });
    expect(res.body.backend).toBe('openbao');
  });

  it('DELETE /:id refuses to destroy a running service', async () => {
    svc.findUnique.mockResolvedValue({ id: 'svc-1', status: 'RUNNING' });
    const res = await request(app).delete('/svc-1');
    expect(res.status).toBe(400);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('DELETE /:id queues destroy and marks the service DESTROYING', async () => {
    svc.findUnique.mockResolvedValue({ id: 'svc-1', status: 'STOPPED', orgId: 'org-1' });
    svc.update.mockResolvedValue({});

    const res = await request(app).delete('/svc-1');

    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith(
      'destroy-service',
      { jobId: 'job-1', serviceId: 'svc-1' },
      { attempts: 1 }
    );
    expect(svc.update).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { status: 'DESTROYING' },
    });
  });

  it('POST /:id/start and /:id/stop guard on the current status', async () => {
    svc.findUnique.mockResolvedValue({ id: 'svc-1', status: 'RUNNING', orgId: 'org-1' });
    expect((await request(app).post('/svc-1/start').send({})).status).toBe(400);

    svc.findUnique.mockResolvedValue({ id: 'svc-1', status: 'STOPPED', orgId: 'org-1' });
    const started = await request(app).post('/svc-1/start').send({});
    expect(started.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith('start-service', { jobId: 'job-1', serviceId: 'svc-1' });

    svc.findUnique.mockResolvedValue({ id: 'svc-1', status: 'STOPPED', orgId: 'org-1' });
    expect((await request(app).post('/svc-1/stop').send({})).status).toBe(400);

    svc.findUnique.mockResolvedValue({ id: 'svc-1', status: 'RUNNING', orgId: 'org-1' });
    const stopped = await request(app).post('/svc-1/stop').send({});
    expect(stopped.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith('stop-service', { jobId: 'job-1', serviceId: 'svc-1' });
  });
});

describe('POST /org/:orgId — service deploy', () => {
  const validBody = {
    serverId: 'srv-1',
    catalogSlug: 'postgres',
    name: 'db',
    config: { db_password: 'pw' },
  };

  function primeHappyPath() {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', orgId: 'org-1', status: 'READY' });
    svc.findFirst.mockResolvedValue(null);
    svc.create.mockResolvedValue({ id: 'svc-9', status: 'PENDING' });
    svc.update.mockResolvedValue({});
  }

  it('creates the service and queues the deploy job', async () => {
    primeHappyPath();

    const res = await request(app).post('/org/org-1').send(validBody);

    expect(res.status).toBe(201);
    expect(svc.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-1',
        serverId: 'srv-1',
        catalogSlug: 'postgres',
        name: 'db',
        status: 'PENDING',
      }),
    });
    expect(queueAdd).toHaveBeenCalledWith(
      'deploy-service',
      expect.objectContaining({
        serviceId: 'svc-9',
        catalogSlug: 'postgres',
        config: { db_password: 'pw' },
      }),
      { attempts: 1 }
    );
    expect(svc.update).toHaveBeenCalledWith({
      where: { id: 'svc-9' },
      data: { status: 'DEPLOYING' },
    });
  });

  it('rejects non-members', async () => {
    orgMembers.findUnique.mockResolvedValue(null);
    const res = await request(app).post('/org/org-1').send(validBody);
    expect(res.status).toBe(403);
  });

  it('rejects servers outside the org', async () => {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', orgId: 'other-org', status: 'READY' });
    const res = await request(app).post('/org/org-1').send(validBody);
    expect(res.status).toBe(404);
  });

  it('rejects when the plan limit is reached', async () => {
    planLimit.mockResolvedValue({ allowed: false, current: 10, limit: 10 });
    primeHappyPath();
    const res = await request(app).post('/org/org-1').send(validBody);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('PLAN_LIMIT_EXCEEDED');
  });

  it('rejects servers that are not ready', async () => {
    servers.findUnique.mockResolvedValue({ id: 'srv-1', orgId: 'org-1', status: 'PROVISIONING' });
    const res = await request(app).post('/org/org-1').send(validBody);
    expect(res.status).toBe(400);
  });

  it('rejects concurrent deployments of the same catalog service', async () => {
    primeHappyPath();
    svc.findFirst.mockResolvedValue({ id: 'svc-existing' });
    const res = await request(app).post('/org/org-1').send(validBody);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DEPLOY_IN_PROGRESS');
  });

  it('validates the config payload shape', async () => {
    const res = await request(app)
      .post('/org/org-1')
      .send({ ...validBody, config: { nested: { bad: true } } });
    expect(res.status).toBe(400);
  });
});
