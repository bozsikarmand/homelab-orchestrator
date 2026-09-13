import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    service: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    server: {
      findUnique: vi.fn(),
    },
    serviceCredentialVersion: {
      create: vi.fn().mockResolvedValue({ id: 'version-1' }),
    },
    orgMember: { findUnique: vi.fn() },
    serviceMember: { findUnique: vi.fn() },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    job: {
      create: vi
        .fn()
        .mockImplementation(({ data }: { data: { id?: string } }) =>
          Promise.resolve({ ...data, id: data.id || 'job-123' })
        ),
    },
  },
}));

vi.mock('../../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = {
      userId: 'admin-1',
      email: 'admin@example.com',
      orgId: 'org-1',
      isPlatformAdmin: false,
    };
    next();
  },
}));

vi.mock('../../lib/queue.js', () => ({
  jobQueue: { add: vi.fn() },
}));

vi.mock('../../services/license.js', () => ({
  checkPlanLimit: vi.fn().mockResolvedValue({ allowed: true, limit: 3, current: 0 }),
}));

import { prisma } from '../../lib/prisma.js';
import { checkPlanLimit } from '../../services/license.js';
import request from 'supertest';
import express from 'express';
import { coreRouter } from './core.js';
import { errorHandler } from '../../middleware/error.js';

const mockPrisma = prisma as unknown as {
  service: {
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  server: { findUnique: ReturnType<typeof vi.fn> };
  serviceCredentialVersion: { create: ReturnType<typeof vi.fn> };
  orgMember: { findUnique: ReturnType<typeof vi.fn> };
  serviceMember: { findUnique: ReturnType<typeof vi.fn> };
  auditLog: { create: ReturnType<typeof vi.fn> };
  job: { create: ReturnType<typeof vi.fn> };
};
const mockCheckPlanLimit = checkPlanLimit as unknown as ReturnType<typeof vi.fn>;

function mockAuth(req: any, _res: any, next: any) {
  req.user = {
    userId: 'admin-1',
    email: 'admin@example.com',
    orgId: 'org-1',
    isPlatformAdmin: false,
  };
  next();
}

describe('Services (core)', () => {
  const app = express();
  app.use(express.json());
  app.use(mockAuth);
  app.use('/services', coreRouter);
  app.use(errorHandler);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('POST /services/:id/credentials/versions', () => {
    it('allows org ADMIN to save a credential version', async () => {
      mockPrisma.service.findUnique.mockResolvedValue({
        id: 'service-1',
        orgId: 'org-1',
        credentials: '{}',
      });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });

      const res = await request(app).post('/services/service-1/credentials/versions');

      expect(res.status).toBe(201);
      expect(mockPrisma.serviceCredentialVersion.create).toHaveBeenCalled();
      expect(mockPrisma.auditLog.create).toHaveBeenCalled();
    });

    it('allows MEMBER org role with ADMIN service membership', async () => {
      mockPrisma.service.findUnique.mockResolvedValue({
        id: 'service-1',
        orgId: 'org-1',
        credentials: '{}',
      });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'MEMBER' });
      mockPrisma.serviceMember.findUnique.mockResolvedValue({ id: 'sm-1', role: 'ADMIN' });

      const res = await request(app).post('/services/service-1/credentials/versions');

      expect(res.status).toBe(201);
      expect(mockPrisma.serviceCredentialVersion.create).toHaveBeenCalled();
    });

    it('rejects MEMBER org role with VIEWER service membership', async () => {
      mockPrisma.service.findUnique.mockResolvedValue({
        id: 'service-1',
        orgId: 'org-1',
        credentials: '{}',
      });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'MEMBER' });
      mockPrisma.serviceMember.findUnique.mockResolvedValue({ id: 'sm-1', role: 'VIEWER' });

      const res = await request(app).post('/services/service-1/credentials/versions');

      expect(res.status).toBe(403);
      expect(mockPrisma.serviceCredentialVersion.create).not.toHaveBeenCalled();
    });

    it('rejects users from a different organization', async () => {
      mockPrisma.service.findUnique.mockResolvedValue({
        id: 'service-1',
        orgId: 'org-1',
        credentials: '{}',
      });
      mockPrisma.orgMember.findUnique.mockResolvedValue(null);

      const res = await request(app).post('/services/service-1/credentials/versions');

      expect(res.status).toBe(403);
      expect(mockPrisma.serviceCredentialVersion.create).not.toHaveBeenCalled();
    });
  });

  describe('POST /services/org/:orgId (F-P8-002)', () => {
    it('deploys a service when plan limit allows', async () => {
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });
      mockPrisma.server.findUnique.mockResolvedValue({
        id: 'server-1',
        orgId: 'org-1',
        status: 'READY',
      });
      mockPrisma.service.findMany.mockResolvedValue([]);
      mockPrisma.service.create.mockResolvedValue({ id: 'service-1', orgId: 'org-1' });
      mockCheckPlanLimit.mockResolvedValue({ allowed: true, limit: 3, current: 0 });

      const res = await request(app).post('/services/org/org-1').send({
        serverId: 'server-1',
        catalogSlug: 'app',
        name: 'Test Service',
        config: {},
      });

      expect(res.status).toBe(201);
      expect(mockCheckPlanLimit).toHaveBeenCalledWith('org-1', 'services');
      expect(mockPrisma.service.create).toHaveBeenCalled();
    });

    it('rejects deployment when service plan limit is exceeded', async () => {
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });
      mockPrisma.server.findUnique.mockResolvedValue({
        id: 'server-1',
        orgId: 'org-1',
        status: 'READY',
      });
      mockCheckPlanLimit.mockResolvedValue({ allowed: false, limit: 3, current: 3 });

      const res = await request(app).post('/services/org/org-1').send({
        serverId: 'server-1',
        catalogSlug: 'app',
        name: 'Test Service',
        config: {},
      });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('PLAN_LIMIT_EXCEEDED');
      expect(mockPrisma.service.create).not.toHaveBeenCalled();
    });
  });
});
