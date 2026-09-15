import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: true };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/rbac.js', () => ({
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireOrg: () => (req: any, _res: any, next: any) => next(),
}));

vi.mock('../lib/queue.js', () => ({
  jobQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../services/audit.js', () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  auditRequest: vi.fn().mockResolvedValue(undefined),
  getAuditContext: vi.fn(() => ({ ip: '127.0.0.1', userAgent: 'test' })),
}));

const rotationPlanMock = vi.hoisted(() => ({
  buildRotationPlan: vi.fn(),
}));

vi.mock('../services/unified-rotation.js', () => rotationPlanMock);

const platformSecretsMock = vi.hoisted(() => ({
  PLATFORM_SECRET_KEYS: ['JWT_SECRET', 'POSTGRES_PASSWORD'],
  listPlatformSecrets: vi.fn(),
  rotatePlatformSecret: vi.fn(),
}));

vi.mock('../services/platform-secrets.js', () => platformSecretsMock);

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/job.js', () => ({ jobRepository: repoMockH(['create']) }));
vi.mock('../repositories/service.js', () => ({ serviceRepository: repoMockH(['findMany']) }));
vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: repoMockH(['findFirst']),
}));
vi.mock('../repositories/organization.js', () => ({
  organizationRepository: repoMockH(['findFirst']),
}));

import { serviceRepository } from '../repositories/service.js';
import { jobRepository } from '../repositories/job.js';
import { jobQueue } from '../lib/queue.js';
import { errorHandler } from '../middleware/error.js';
import { secretRotationRouter } from './secret-rotation.js';
import { unifiedSecretsRouter } from './unified-secrets.js';
import { platformSecretsRouter } from './platform-secrets.js';

const services = serviceRepository as any;
const jobs = jobRepository as any;
const queueAdd = jobQueue.add as any;

function mount(router: express.Router, path: string) {
  const app = express();
  app.use(express.json());
  app.use(path, router);
  app.use(errorHandler as any);
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  jobs.create.mockResolvedValue({ id: 'job-1' });
});

describe('secret rotation routes', () => {
  let app: express.Express;
  beforeEach(() => {
    app = mount(secretRotationRouter, '/');
  });

  it('lists rotation targets including running minecraft services', async () => {
    services.findMany.mockResolvedValue([
      { id: 'svc-1', name: 'mc', catalogSlug: 'game-server', ipAddress: '10.0.0.9' },
    ]);

    const res = await request(app).get('/settings/secrets/rotation-targets');

    expect(res.status).toBe(200);
    expect(res.body.targets[0]).toEqual(
      expect.objectContaining({ id: 'openbao-root', type: 'openbao-root' })
    );
    expect(res.body.targets[1]).toEqual(
      expect.objectContaining({
        id: 'playit-global',
        kvPath: 'playit/minecraft',
        affectedServices: [{ id: 'svc-1', name: 'mc', ipAddress: '10.0.0.9' }],
      })
    );
  });

  it('rotating openbao-root creates a single credentials job', async () => {
    const res = await request(app)
      .post('/settings/secrets/rotate')
      .send({ target: 'openbao-root' });

    expect(res.status).toBe(200);
    expect(res.body.jobs).toEqual([{ id: 'job-1', type: 'openbao-root' }]);
    expect(queueAdd).toHaveBeenCalledWith('rotate-credentials', {
      jobId: 'job-1',
      rotationType: 'openbao-root',
    });
  });

  it('playit-global rotation requires a new value and targets running VMs', async () => {
    const missing = await request(app)
      .post('/settings/secrets/rotate')
      .send({ target: 'playit-global' });
    expect(missing.status).toBe(400);

    services.findMany.mockResolvedValue([
      {
        id: 'svc-1',
        name: 'mc',
        catalogSlug: 'game-server',
        ipAddress: '10.0.0.9',
        server: { provider: { credentials: { sshJumpHost: 'jump.example.com' } } },
      },
      {
        id: 'svc-2',
        name: 'mc2',
        catalogSlug: 'game-server',
        ipAddress: null,
        server: { provider: { credentials: null } },
      },
    ]);

    const res = await request(app)
      .post('/settings/secrets/rotate')
      .send({ target: 'playit-global', newValue: 'new-secret' });

    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith(
      'rotate-credentials',
      expect.objectContaining({
        rotationType: 'kv-secret',
        path: 'playit/minecraft',
        key: 'secret_key',
        newValue: 'new-secret',
        vmTargets: [
          expect.objectContaining({ ipAddress: '10.0.0.9', jumpHost: 'jump.example.com' }),
        ],
      })
    );
  });

  it('target=all creates both jobs', async () => {
    services.findMany.mockResolvedValue([]);
    const res = await request(app)
      .post('/settings/secrets/rotate')
      .send({ target: 'all', newValue: 'x' });

    expect(res.status).toBe(200);
    expect(res.body.jobs).toHaveLength(2);
  });
});

describe('unified secrets routes', () => {
  let app: express.Express;
  beforeEach(() => {
    app = mount(unifiedSecretsRouter, '/unified');
  });

  it('GET / returns the rotation plan', async () => {
    rotationPlanMock.buildRotationPlan.mockResolvedValue({
      steps: [{ id: 'JWT_SECRET', name: 'JWT Secret', restartRequired: true }],
      restartRequired: true,
    });
    const res = await request(app).get('/unified/');
    expect(res.body).toEqual({
      targets: [{ id: 'JWT_SECRET', name: 'JWT Secret', restartRequired: true }],
      restartRequired: true,
    });
  });

  it('rotate-all validates manual values and filters unknown steps', async () => {
    rotationPlanMock.buildRotationPlan.mockResolvedValue({
      steps: [
        { id: 'JWT_SECRET', name: 'JWT', manualInputRequired: false },
        { id: 'PLAYIT_GLOBAL', name: 'playit', manualInputRequired: true },
        { id: 'MAXMIND_LICENSE_KEY', name: 'maxmind', manualInputRequired: true },
      ],
      restartRequired: false,
    });

    const missing = await request(app)
      .post('/unified/rotate-all')
      .send({ steps: ['PLAYIT_GLOBAL'], manualValues: {} });
    expect(missing.status).toBe(400);
    expect(missing.body.error.message).toMatch(/Manual value required/);

    const res = await request(app)
      .post('/unified/rotate-all')
      .send({
        steps: ['JWT_SECRET', 'PLAYIT_GLOBAL', 'UNKNOWN_STEP'],
        manualValues: { PLAYIT_GLOBAL: 'value' },
      });

    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith(
      'rotate-all-secrets',
      expect.objectContaining({ steps: ['JWT_SECRET', 'PLAYIT_GLOBAL'] })
    );
  });

  it('rotate-all without steps rotates everything', async () => {
    rotationPlanMock.buildRotationPlan.mockResolvedValue({
      steps: [{ id: 'JWT_SECRET', name: 'JWT', manualInputRequired: false }],
      restartRequired: true,
    });
    const res = await request(app).post('/unified/rotate-all').send({});
    expect(res.status).toBe(200);
    expect(res.body.jobId).toBe('job-1');
  });
});

describe('platform secrets routes', () => {
  let app: express.Express;
  beforeEach(() => {
    app = mount(platformSecretsRouter, '/platform');
  });

  it('lists secrets and rejects unknown keys', async () => {
    platformSecretsMock.listPlatformSecrets.mockResolvedValue([{ key: 'JWT_SECRET' }]);
    expect((await request(app).get('/platform/')).body.secrets).toHaveLength(1);

    const unknown = await request(app).post('/platform/NOPE/rotate').send({});
    expect(unknown.status).toBe(400);
  });

  it('rotates a known key with an optional manual value', async () => {
    platformSecretsMock.rotatePlatformSecret.mockResolvedValue({ newPrefix: 'jwt****' });

    const res = await request(app).post('/platform/JWT_SECRET/rotate').send({ newValue: 'manual' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, newPrefix: 'jwt****' });
    expect(platformSecretsMock.rotatePlatformSecret).toHaveBeenCalledWith('JWT_SECRET', 'manual');
  });
});
