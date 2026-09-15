import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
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

vi.mock('../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

const createProviderMock = vi.hoisted(() => vi.fn());
const isProviderSupportedMock = vi.hoisted(() => vi.fn().mockReturnValue(true));

vi.mock('../providers/registry.js', () => ({
  createProvider: createProviderMock,
  isProviderSupported: isProviderSupportedMock,
}));

vi.mock('../services/billing.js', () => ({
  isBillingEnabled: vi.fn().mockReturnValue(false),
  PLAN_LIMITS: {},
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: repoMockH(['findUnique']),
}));
vi.mock('../repositories/provider.js', () => ({
  providerRepository: repoMockH(['findUnique', 'findMany', 'update', 'delete']),
}));
vi.mock('../repositories/organization.js', () => ({
  organizationRepository: repoMockH(['findUnique']),
}));

import { providerRepository } from '../repositories/provider.js';
import { providersRouter } from './providers.js';

const providers = providerRepository as any;

let app: express.Express;
let originalRegions: string | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  isProviderSupportedMock.mockReturnValue(true);
  originalRegions = process.env.ALLOWED_PROVIDER_REGIONS;
  delete process.env.ALLOWED_PROVIDER_REGIONS;
  app = express();
  app.use(express.json());
  app.use('/providers', providersRouter);
});

afterEach(() => {
  if (originalRegions === undefined) delete process.env.ALLOWED_PROVIDER_REGIONS;
  else process.env.ALLOWED_PROVIDER_REGIONS = originalRegions;
});

describe('providers routes (extended)', () => {
  it('GET /:orgId lists providers with masked credentials', async () => {
    providers.findMany.mockResolvedValue([
      {
        id: 'p1',
        name: 'pve',
        type: 'PROXMOX',
        credentials: { endpoint: 'https://pve:8006', apiToken: 'super-secret-token' },
      },
    ]);

    const res = await request(app).get('/providers/org-1');

    expect(res.status).toBe(200);
    // masked: first two chars + bullets, original value gone
    expect(res.body[0].credentials.apiToken).toBe('su••••••••');
    expect(res.body[0].credentials.apiToken).not.toContain('super-secret-token');
    expect(res.body[0].credentials.endpoint).toBe('https://pve:8006');
  });

  it('GET /:orgId/:providerId masks credentials and 404s unknown IDs', async () => {
    providers.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).get('/providers/org-1/missing')).status).toBe(404);

    providers.findUnique.mockResolvedValue({
      id: 'p1',
      name: 'pve',
      credentials: { tokenSecret: 's3cr3t' },
      _count: { servers: 0 },
    });
    const res = await request(app).get('/providers/org-1/p1');
    expect(res.status).toBe(200);
    expect(res.body.credentials.tokenSecret).toBe('s3••••••••');
  });

  it('POST /:orgId/:providerId/test verifies and persists the status', async () => {
    providers.findUnique.mockResolvedValue({
      id: 'p1',
      type: 'PROXMOX',
      credentials: {},
    });
    const disconnect = vi.fn();
    createProviderMock.mockReturnValue({
      testConnection: vi.fn().mockResolvedValue({ success: true, message: 'ok' }),
      disconnect,
    });
    providers.update.mockResolvedValue({});

    const res = await request(app).post('/providers/org-1/p1/test').send({});

    expect(res.status).toBe(200);
    expect(providers.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { status: 'CONNECTED' },
    });
    expect(disconnect).toHaveBeenCalled();
  });

  it('marks the provider ERROR when the test fails', async () => {
    providers.findUnique.mockResolvedValue({ id: 'p1', type: 'PROXMOX', credentials: {} });
    createProviderMock.mockReturnValue({
      testConnection: vi.fn().mockResolvedValue({ success: false, message: 'unauthorized' }),
      disconnect: vi.fn(),
    });
    providers.update.mockResolvedValue({});

    await request(app).post('/providers/org-1/p1/test').send({});

    expect(providers.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { status: 'ERROR' },
    });
  });

  it('rejects unsupported provider types on test', async () => {
    providers.findUnique.mockResolvedValue({ id: 'p1', type: 'EXOTIC', credentials: {} });
    isProviderSupportedMock.mockReturnValue(false);
    const res = await request(app).post('/providers/org-1/p1/test').send({});
    expect(res.status).toBe(400);
  });

  it('GET next-vmid and storage-pools are Proxmox-only', async () => {
    providers.findUnique.mockResolvedValue({ id: 'p1', type: 'HETZNER', credentials: {} });
    expect((await request(app).get('/providers/org-1/p1/next-vmid')).status).toBe(400);
    expect((await request(app).get('/providers/org-1/p1/storage-pools')).status).toBe(400);
  });

  it('allocates the next VM ID through the provider', async () => {
    providers.findUnique.mockResolvedValue({ id: 'p1', type: 'PROXMOX', credentials: {} });
    const disconnect = vi.fn();
    createProviderMock.mockReturnValue({ getNextVmId: vi.fn().mockResolvedValue(106), disconnect });

    const res = await request(app).get('/providers/org-1/p1/next-vmid');
    expect(res.status).toBe(200);
    expect(res.body.vmId).toBe(106);
    expect(disconnect).toHaveBeenCalled();
  });

  it('PUT keeps original values for masked credential fields', async () => {
    providers.findUnique.mockResolvedValue({
      id: 'p1',
      name: 'pve',
      credentials: { endpoint: 'https://pve:8006', apiToken: 'original-token' },
    });
    providers.update.mockResolvedValue({});

    const res = await request(app)
      .put('/providers/org-1/p1')
      .send({
        name: 'renamed',
        credentials: { apiToken: '********', endpoint: 'https://new:8006' },
      });

    expect(res.status).toBe(200);
    expect(providers.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({
        name: 'renamed',
        credentials: { endpoint: 'https://new:8006', apiToken: 'original-token' },
      }),
    });
  });

  it('PUT enforces the region allow-list', async () => {
    process.env.ALLOWED_PROVIDER_REGIONS = 'eu-central-1,eu-west-1';
    const res = await request(app).put('/providers/org-1/p1').send({ region: 'us-east-1' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/residency policy/);
  });

  it('DELETE refuses providers with servers', async () => {
    providers.findUnique.mockResolvedValue({
      id: 'p1',
      name: 'pve',
      type: 'PROXMOX',
      _count: { servers: 1 },
    });
    const res = await request(app).delete('/providers/org-1/p1');
    expect(res.status).toBe(400);
    expect(providers.delete).not.toHaveBeenCalled();

    providers.findUnique.mockResolvedValue({
      id: 'p1',
      name: 'pve',
      type: 'PROXMOX',
      _count: { servers: 0 },
    });
    expect((await request(app).delete('/providers/org-1/p1')).status).toBe(200);
    expect(providers.delete).toHaveBeenCalledWith({ where: { id: 'p1' } });
  });
});
