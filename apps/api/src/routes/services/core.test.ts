import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    service: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    serviceCredentialVersion: {
      create: vi.fn().mockResolvedValue({ id: 'version-1' }),
    },
    orgMember: { findUnique: vi.fn() },
    serviceMember: { findUnique: vi.fn() },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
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

import { prisma } from '../../lib/prisma.js';
import request from 'supertest';
import express from 'express';
import { coreRouter } from './core.js';
import { errorHandler } from '../../middleware/error.js';

const mockPrisma = prisma as unknown as {
  service: {
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  serviceCredentialVersion: { create: ReturnType<typeof vi.fn> };
  orgMember: { findUnique: ReturnType<typeof vi.fn> };
  serviceMember: { findUnique: ReturnType<typeof vi.fn> };
  auditLog: { create: ReturnType<typeof vi.fn> };
};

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
});
