import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express, { Router } from 'express';

vi.mock('../../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: true };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../middleware/rbac.js', () => ({
  requireOrg: () => (req: any, _res: any, next: any) => {
    req.orgMember = { role: 'ADMIN', orgId: req.params?.orgId ?? 'org-1' };
    next();
  },
  requireServiceAccess: () => (_req: any, _res: any, next: any) => next(),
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
  getConfigService: vi.fn(() => ({
    getOrgSettings: vi.fn().mockResolvedValue({ domain: 'example.com' }),
    setOrgSettings: vi.fn().mockResolvedValue(undefined),
  })),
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
  orgMemberRepository: repoMockH(['findMany', 'count', 'findUnique']),
}));
vi.mock('../../repositories/organization.js', () => ({
  organizationRepository: repoMockH(['findMany', 'findUnique', 'update', 'count']),
  createOrganizationWithOwner: vi.fn(),
  deleteOrganizationWithDependencies: vi.fn(),
}));
vi.mock('../../repositories/server.js', () => ({ serverRepository: repoMockH(['findMany']) }));
vi.mock('../../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findMany', 'findUnique', 'update', 'findFirst', 'create']),
}));
vi.mock('../../repositories/user.js', () => ({ userRepository: repoMockH(['findUnique']) }));
vi.mock('../../repositories/team.js', () => ({ teamRepository: repoMockH(['findMany']) }));
vi.mock('../../repositories/teamQuota.js', () => ({
  teamQuotaRepository: repoMockH(['findMany']),
}));
vi.mock('../../repositories/ldapDirectoryConfig.js', () => ({
  ldapDirectoryConfigRepository: repoMockH(['findUnique']),
}));

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock }));

const fsMock = vi.hoisted(() => ({
  readdir: vi.fn(),
  readFile: vi.fn(),
  rm: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('fs/promises', () => ({ ...fsMock, default: fsMock }));

import { orgMemberRepository } from '../../repositories/orgMember.js';
import {
  organizationRepository,
  createOrganizationWithOwner,
  deleteOrganizationWithDependencies,
} from '../../repositories/organization.js';
import { serverRepository } from '../../repositories/server.js';
import { serviceRepository } from '../../repositories/service.js';
import { jobRepository } from '../../repositories/job.js';
import { jobQueue } from '../../lib/queue.js';
import { getConfigService } from '../../services/config.js';
import { getSecretsManager } from '../../services/secrets-manager.js';
import { registerCoreRoutes } from './core.js';

const members = orgMemberRepository as any;
const orgs = organizationRepository as any;
const servers = serverRepository as any;
const services = serviceRepository as any;
const jobs = jobRepository as any;
const queueAdd = jobQueue.add as any;
const createOrg = createOrganizationWithOwner as unknown as ReturnType<typeof vi.fn>;
const deleteOrg = deleteOrganizationWithDependencies as unknown as ReturnType<typeof vi.fn>;
const getSecrets = getSecretsManager as unknown as ReturnType<typeof vi.fn>;

function buildApp() {
  const app = express();
  app.use(express.json());
  const router = Router();
  registerCoreRoutes(router);
  app.use('/', router);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(err.statusCode ?? 500).json({ message: err.message });
  });
  return app;
}

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  app = buildApp();
});

describe('orgs core routes', () => {
  it('GET / lists memberships with roles and pagination', async () => {
    members.findMany.mockResolvedValue([{ orgId: 'org-1', role: 'OWNER' }]);
    members.count.mockResolvedValue(1);
    orgs.findMany.mockResolvedValue([
      {
        id: 'org-1',
        name: 'Acme',
        slug: 'acme',
        plan: 'PRO',
        _count: { members: 3, servers: 1, services: 5 },
      },
    ]);

    const res = await request(app).get('/?limit=10&offset=0');

    expect(res.status).toBe(200);
    expect(res.body.orgs[0]).toEqual(
      expect.objectContaining({
        id: 'org-1',
        role: 'OWNER',
        _count: { members: 3, servers: 1, services: 5 },
      })
    );
    expect(res.body.pagination).toEqual({ limit: 10, offset: 0, total: 1 });
  });

  it('GET /:orgId/costs computes monthly totals from hourly server costs', async () => {
    servers.findMany.mockResolvedValue([
      { id: 'srv-1', name: 'pve', costCurrency: 'EUR', costPerHour: 0.1, status: 'READY' },
    ]);
    services.findMany.mockResolvedValue([
      {
        id: 'svc-1',
        name: 'app',
        catalogSlug: 'app',
        costCurrency: 'EUR',
        monthlyCost: 30,
        status: 'RUNNING',
      },
    ]);

    const res = await request(app).get('/org-1/costs');

    expect(res.status).toBe(200);
    expect(res.body.currency).toBe('EUR');
    expect(res.body.servers[0].monthlyCost).toBeCloseTo(73); // 0.1 * 730
    expect(res.body.total).toBeCloseTo(103);
  });

  it('GET /:orgId returns the org with the caller role or 404', async () => {
    orgs.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).get('/org-9')).status).toBe(404);

    orgs.findUnique.mockResolvedValue({
      id: 'org-1',
      name: 'Acme',
      _count: { members: 3, servers: 1, services: 5, jobs: 12 },
    });
    const res = await request(app).get('/org-1');
    expect(res.status).toBe(200);
    expect(res.body.currentRole).toBe('ADMIN');
    expect(res.body._count.jobs).toBe(12);
  });

  it('POST / creates an org and rejects duplicate slugs', async () => {
    orgs.findUnique.mockResolvedValueOnce({ id: 'existing' });
    const dup = await request(app).post('/').send({ name: 'Acme', slug: 'acme' });
    expect(dup.status).toBe(400);
    expect(dup.body.error).toMatch(/Slug already taken/);

    orgs.findUnique.mockResolvedValueOnce(null);
    createOrg.mockResolvedValue({ id: 'org-2', name: 'Beta', slug: 'beta' });
    const created = await request(app).post('/').send({ name: 'Beta', slug: 'beta' });
    expect(created.status).toBe(201);
    expect(createOrg).toHaveBeenCalledWith({ name: 'Beta', slug: 'beta' }, 'user-1');
  });

  it('POST / validates the slug format', async () => {
    const res = await request(app).post('/').send({ name: 'Bad', slug: 'No_UpperCase' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Validation failed/);
  });

  it('PATCH /:orgId renames the org', async () => {
    orgs.update.mockResolvedValue({ id: 'org-1', name: 'Acme 2' });
    const res = await request(app).patch('/org-1').send({ name: 'Acme 2' });
    expect(res.status).toBe(200);
    expect(orgs.update).toHaveBeenCalledWith({ where: { id: 'org-1' }, data: { name: 'Acme 2' } });
  });

  it('GET/PUT /:orgId/settings round-trips through the config service', async () => {
    const getSettings = await request(app).get('/org-1/settings');
    expect(getSettings.status).toBe(200);
    expect(getSettings.body.domain).toBe('example.com');

    const put = await request(app)
      .put('/org-1/settings')
      .send({ domain: 'new.dev', defaultGateway: '10.0.0.1', auditLogRetentionDays: '90' });
    expect(put.status).toBe(200);
  });

  it('PUT /:orgId/settings rejects unknown keys (strict schema)', async () => {
    const res = await request(app).put('/org-1/settings').send({ domain: 'x.dev', bogus: 1 });
    expect(res.status).toBe(400);
  });

  it('DELETE /:orgId clears service secrets and all dependencies', async () => {
    services.findMany.mockResolvedValue([
      { id: 'svc-1', catalogSlug: 'postgres' },
      { id: 'svc-2', catalogSlug: 'app' },
    ]);
    const deleteServiceSecrets = vi.fn().mockResolvedValue(undefined);
    getSecrets.mockResolvedValue({ backend: 'openbao', deleteServiceSecrets });
    deleteOrg.mockResolvedValue(undefined);

    const res = await request(app).delete('/org-1');

    expect(res.status).toBe(200);
    expect(deleteServiceSecrets).toHaveBeenCalledTimes(2);
    expect(deleteOrg).toHaveBeenCalledWith('org-1');
  });

  it('POST /:orgId/gitops-sync rejects missing config and non-HTTPS URLs', async () => {
    const getOrgSettings = vi.fn().mockResolvedValue({});
    (getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ getOrgSettings });

    const noRepo = await request(app).post('/org-1/gitops-sync').send({});
    expect(noRepo.status).toBe(400);
    expect(noRepo.body.error).toMatch(/not configured/);

    const nonHttps = await request(app)
      .post('/org-1/gitops-sync')
      .send({ repoUrl: 'http://insecure.example/repo.git' });
    expect(nonHttps.status).toBe(400);
    expect(nonHttps.body.error).toMatch(/HTTPS/);
  });

  it('POST /:orgId/gitops-sync clones, diffs and creates/updates services', async () => {
    const getOrgSettings = vi.fn().mockResolvedValue({
      gitopsRepo: 'https://gitlab.com/acme/homelab.git',
      gitopsBranch: 'main',
    });
    (getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ getOrgSettings });

    execFileMock.mockImplementation(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) =>
        cb(null, { stdout: '', stderr: '' })
    );
    fsMock.readdir.mockImplementation(async (dir: string) => {
      if (String(dir).endsWith('homelab/services')) return ['web.yaml', 'broken.yaml'];
      throw new Error('ENOENT');
    });
    fsMock.readFile.mockImplementation(async (_p: string, _e: string) => {
      if (String(_p).endsWith('web.yaml')) {
        return [
          'name: web',
          'catalogSlug: app',
          'serverId: srv-1',
          'config:',
          '  image: nginx',
        ].join('\n');
      }
      return 'name: broken\n'; // missing catalogSlug/serverId -> skipped
    });

    const svcRepo = serviceRepository as any;
    svcRepo.findFirst
      .mockResolvedValueOnce({ id: 'svc-existing', status: 'RUNNING' }) // web exists
      .mockResolvedValueOnce(null); // db does not
    svcRepo.update.mockResolvedValue({});
    svcRepo.create.mockResolvedValue({ id: 'svc-new' });

    const res = await request(app).post('/org-1/gitops-sync').send({});

    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([
      { name: 'web', action: 'updated', serviceId: 'svc-existing' },
    ]);
    expect(svcRepo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'svc-existing' },
        data: expect.objectContaining({ catalogSlug: 'app', config: { image: 'nginx' } }),
      })
    );
    expect(fsMock.rm).toHaveBeenCalledWith(expect.stringContaining('gitops-org-1'), {
      recursive: true,
      force: true,
    });
  });

  it('POST /:orgId/gitops-sync creates new services and queues deploys', async () => {
    const getOrgSettings = vi.fn().mockResolvedValue({
      gitopsRepo: 'https://gitlab.com/acme/homelab.git',
    });
    (getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ getOrgSettings });

    execFileMock.mockImplementation(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) =>
        cb(null, { stdout: '', stderr: '' })
    );
    fsMock.readdir.mockImplementation(async (dir: string) => {
      if (String(dir).endsWith('homelab/services')) return ['db.yaml'];
      throw new Error('ENOENT');
    });
    fsMock.readFile.mockResolvedValue(
      ['name: db', 'catalogSlug: postgres', 'serverId: srv-1', 'dependsOn:', '  - web'].join('\n')
    );

    const svcRepo = serviceRepository as any;
    svcRepo.findFirst.mockResolvedValue(null);
    svcRepo.create.mockResolvedValue({ id: 'svc-db' });

    const res = await request(app).post('/org-1/gitops-sync').send({});

    expect(res.status).toBe(200);
    expect(svcRepo.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-1',
        serverId: 'srv-1',
        catalogSlug: 'postgres',
        name: 'db',
        status: 'PENDING',
        dependsOn: ['web'],
      }),
    });
    expect(queueAdd).toHaveBeenCalledWith(
      'deploy-service',
      expect.objectContaining({ serviceId: 'svc-db', orgId: 'org-1' })
    );
  });

  it('POST /:orgId/gitops-sync reports clone failures and empty repos', async () => {
    const getOrgSettings = vi.fn().mockResolvedValue({
      gitopsRepo: 'https://gitlab.com/acme/homelab.git',
    });
    (getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ getOrgSettings });

    execFileMock.mockImplementation(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) =>
        cb(new Error('authentication failed'))
    );
    const failed = await request(app).post('/org-1/gitops-sync').send({});
    expect(failed.status).toBe(500);
    expect(failed.body.message).toMatch(/authentication failed/);

    execFileMock.mockImplementation(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) =>
        cb(null, { stdout: '', stderr: '' })
    );
    fsMock.readdir.mockRejectedValue(new Error('ENOENT'));
    const empty = await request(app).post('/org-1/gitops-sync').send({});
    expect(empty.status).toBe(400);
    expect(empty.body.error).toMatch(/No service definitions/);
  });

  it('POST /:orgId/export queues an org data export job', async () => {
    jobs.create.mockResolvedValue({ id: 'job-9' });
    const res = await request(app).post('/org-1/export').send({});
    expect(res.status).toBe(202);
    expect(queueAdd).toHaveBeenCalledWith(
      'org-data-export',
      expect.objectContaining({ jobId: 'job-9' })
    );
  });
});
