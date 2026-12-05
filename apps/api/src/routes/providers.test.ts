import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN' };
    next();
  },
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/rbac.js', () => ({
  requireOrg: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../providers/registry.js', () => ({
  createProvider: vi.fn(),
  isProviderSupported: vi.fn().mockReturnValue(true),
}));

vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../repositories/provider.js', () => ({
  providerRepository: {
    create: vi.fn().mockResolvedValue({ id: 'provider-1', credentials: {} }),
    findUnique: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    update: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue({}),
  },
}));

import { orgMemberRepository } from '../repositories/orgMember.js';
import { providerRepository } from '../repositories/provider.js';
import request from 'supertest';
import express from 'express';
import { providersRouter } from './providers.js';

const mockOrgMemberRepo = orgMemberRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockProviderRepo = providerRepository as unknown as {
  create: ReturnType<typeof vi.fn>;
};

describe('POST /api/providers (F-P8-007)', () => {
  const app = express();
  app.use(express.json());
  app.use('/providers', providersRouter);

  let originalRegions: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    mockOrgMemberRepo.findUnique.mockResolvedValue({ role: 'ADMIN' });
    originalRegions = process.env.ALLOWED_PROVIDER_REGIONS;
  });

  afterEach(() => {
    if (originalRegions === undefined) {
      delete process.env.ALLOWED_PROVIDER_REGIONS;
    } else {
      process.env.ALLOWED_PROVIDER_REGIONS = originalRegions;
    }
  });

  it('creates a provider when no region allow-list is configured', async () => {
    delete process.env.ALLOWED_PROVIDER_REGIONS;
    const res = await request(app).post('/providers').send({
      orgId: 'org-1',
      type: 'AWS',
      name: 'aws-prod',
      region: 'us-west-2',
      credentials: {},
    });

    expect(res.status).toBe(201);
    expect(mockProviderRepo.create).toHaveBeenCalled();
  });

  it('rejects a provider region outside the allow-list', async () => {
    process.env.ALLOWED_PROVIDER_REGIONS = 'eu-central-1,eu-west-1';
    const res = await request(app).post('/providers').send({
      orgId: 'org-1',
      type: 'AWS',
      name: 'aws-us',
      region: 'us-east-1',
      credentials: {},
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Validation failed');
    expect(mockProviderRepo.create).not.toHaveBeenCalled();
  });

  it('accepts a provider region inside the allow-list', async () => {
    process.env.ALLOWED_PROVIDER_REGIONS = 'eu-central-1,eu-west-1';
    const res = await request(app).post('/providers').send({
      orgId: 'org-1',
      type: 'AWS',
      name: 'aws-eu',
      region: 'eu-central-1',
      credentials: {},
    });

    expect(res.status).toBe(201);
    expect(mockProviderRepo.create).toHaveBeenCalled();
  });

  it('resolves defaultNode from the cluster when a PROXMOX provider omits it', async () => {
    delete process.env.ALLOWED_PROVIDER_REGIONS;
    const { createProvider } = await import('../providers/registry.js');
    (createProvider as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      listNodes: vi.fn().mockResolvedValue([{ name: 'tir' }]),
      disconnect: vi.fn(),
    });

    const res = await request(app)
      .post('/providers')
      .send({
        orgId: 'org-1',
        type: 'PROXMOX',
        name: 'pve',
        credentials: { endpoint: 'https://pve:8006', tokenId: 'x', tokenSecret: 'y' },
      });

    expect(res.status).toBe(201);
    expect(mockProviderRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          credentials: expect.objectContaining({ defaultNode: 'tir' }),
        }),
      })
    );
  });

  it('keeps credentials untouched when the node lookup fails', async () => {
    delete process.env.ALLOWED_PROVIDER_REGIONS;
    const { createProvider } = await import('../providers/registry.js');
    (createProvider as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      listNodes: vi.fn().mockRejectedValue(new Error('unreachable')),
      disconnect: vi.fn(),
    });

    const res = await request(app)
      .post('/providers')
      .send({
        orgId: 'org-1',
        type: 'PROXMOX',
        name: 'pve-down',
        credentials: { endpoint: 'https://pve:8006' },
      });

    expect(res.status).toBe(201);
    expect(mockProviderRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          credentials: expect.not.objectContaining({ defaultNode: expect.anything() }),
        }),
      })
    );
  });
});
