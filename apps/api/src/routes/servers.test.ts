import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    server: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn().mockResolvedValue({ id: 'server-1', costPerHour: 0.5, costCurrency: 'EUR' }),
    },
    orgMember: { findUnique: vi.fn() },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  },
}));

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = {
      userId: 'admin-1',
      email: 'admin@example.com',
      orgId: 'org-1',
      orgRole: 'ADMIN',
      isPlatformAdmin: false,
    };
    next();
  },
  requireResourceScope: (_resource: string) => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../lib/queue.js', () => ({
  jobQueue: { add: vi.fn() },
}));

import { prisma } from '../lib/prisma.js';
import request from 'supertest';
import express from 'express';
import { serversRouter } from './servers.js';
import { errorHandler } from '../middleware/error.js';

const mockPrisma = prisma as unknown as {
  server: {
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  orgMember: { findUnique: ReturnType<typeof vi.fn> };
  auditLog: { create: ReturnType<typeof vi.fn> };
};

describe('Servers', () => {
  const app = express();
  app.use(express.json());
  app.use('/servers', serversRouter);
  app.use(errorHandler);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('PATCH /servers/:id/cost', () => {
    it('allows ADMIN to update server cost', async () => {
      mockPrisma.server.findUnique.mockResolvedValue({ id: 'server-1', orgId: 'org-1' });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });

      const res = await request(app)
        .patch('/servers/server-1/cost')
        .send({ costPerHour: 0.5, costCurrency: 'EUR' });

      expect(res.status).toBe(200);
      expect(res.body.costPerHour).toBe(0.5);
      expect(mockPrisma.server.update).toHaveBeenCalledWith({
        where: { id: 'server-1' },
        data: { costPerHour: 0.5, costCurrency: 'EUR' },
      });
      expect(mockPrisma.auditLog.create).toHaveBeenCalled();
    });

    it('rejects VIEWER users', async () => {
      mockPrisma.server.findUnique.mockResolvedValue({ id: 'server-1', orgId: 'org-1' });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'VIEWER' });

      const res = await request(app)
        .patch('/servers/server-1/cost')
        .send({ costPerHour: 0.5, costCurrency: 'EUR' });

      expect(res.status).toBe(403);
      expect(mockPrisma.server.update).not.toHaveBeenCalled();
    });

    it('rejects users from a different organization', async () => {
      mockPrisma.server.findUnique.mockResolvedValue({ id: 'server-1', orgId: 'org-1' });
      mockPrisma.orgMember.findUnique.mockResolvedValue(null);

      const res = await request(app)
        .patch('/servers/server-1/cost')
        .send({ costPerHour: 0.5, costCurrency: 'EUR' });

      expect(res.status).toBe(403);
      expect(mockPrisma.server.update).not.toHaveBeenCalled();
    });
  });
});
