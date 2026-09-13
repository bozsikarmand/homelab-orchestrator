import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    orgMember: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => next(),
  requireScope: () => (req: any, _res: any, next: any) => next(),
}));

vi.mock('../services/config.js', () => ({
  getConfigService: vi.fn().mockReturnValue({
    getConfig: vi.fn(),
    setConfig: vi.fn().mockResolvedValue(undefined),
    deleteConfig: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('../services/cloudflare.js', () => ({
  CloudflareClient: vi.fn().mockImplementation(() => ({
    verify: vi.fn().mockResolvedValue({ id: 'token-id', status: 'active' }),
    listZones: vi.fn().mockResolvedValue([{ id: 'zone-1', name: 'example.com' }]),
  })),
  getCloudflareTokenKey: (orgId: string) => `cloudflare.apiToken.${orgId}`,
  getCloudflareConfigKey: (orgId: string) => `cloudflare.config.${orgId}`,
}));

import { prisma } from '../lib/prisma.js';
import request from 'supertest';
import express from 'express';
import { cloudflareRouter } from './cloudflare.js';
import { errorHandler } from '../middleware/error.js';

const mockPrisma = prisma as unknown as {
  orgMember: {
    findUnique: ReturnType<typeof vi.fn>;
  };
};

describe('cloudflare router org scoping (F-P2b-007 / F-P2d-007)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = {
      userId: 'user-1',
      email: 'admin@example.com',
      orgId: 'org-a',
      orgRole: 'ADMIN',
      isPlatformAdmin: false,
    };
    next();
  });
  app.use('/api/cloudflare', cloudflareRouter);
  app.use(errorHandler);

  it('allows org admin to read Cloudflare status', async () => {
    mockPrisma.orgMember.findUnique.mockResolvedValue({
      orgId: 'org-a',
      userId: 'user-1',
      role: 'ADMIN',
    });

    const res = await request(app).get('/api/cloudflare/status');
    expect(res.status).toBe(200);
    expect(res.body.connected).toBe(false);
  });

  it('rejects org viewer for admin-only CF routes', async () => {
    mockPrisma.orgMember.findUnique.mockResolvedValue({
      orgId: 'org-a',
      userId: 'user-1',
      role: 'VIEWER',
    });

    const res = await request(app).get('/api/cloudflare/status');
    expect(res.status).toBe(403);
  });

  it('rejects user who is not a member of the active org', async () => {
    mockPrisma.orgMember.findUnique.mockResolvedValue(null);

    const res = await request(app).get('/api/cloudflare/status');
    expect(res.status).toBe(403);
  });
});
