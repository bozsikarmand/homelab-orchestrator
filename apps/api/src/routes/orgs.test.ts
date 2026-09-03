import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    orgMember: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    service: { findMany: vi.fn() },
    backup: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    backupIntegrityReport: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    organization: {
      delete: vi.fn().mockResolvedValue({ id: 'org-1' }),
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn((operations: Promise<unknown>[]) => Promise.all(operations)),
  },
}));

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = {
      userId: 'owner-1',
      email: 'owner@example.com',
      orgId: 'org-1',
      isPlatformAdmin: false,
    };
    next();
  },
}));

vi.mock('../lib/queue.js', () => ({
  jobQueue: { add: vi.fn() },
}));

vi.mock('../services/openbao-factory.js', () => ({
  getOpenBaoClient: vi.fn().mockResolvedValue({
    deleteServiceSecrets: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('../services/config.js', () => ({
  getConfigService: vi.fn(() => ({
    setOrgSettings: vi.fn().mockResolvedValue(undefined),
    getOrgSettings: vi.fn().mockResolvedValue({}),
  })),
}));

import { prisma } from '../lib/prisma.js';
import { getOpenBaoClient } from '../services/openbao-factory.js';
import request from 'supertest';
import express from 'express';
import { orgsRouter } from './orgs.js';
import { errorHandler } from '../middleware/error.js';

const mockPrisma = prisma as unknown as {
  orgMember: {
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
  };
  service: { findMany: ReturnType<typeof vi.fn> };
  backup: { deleteMany: ReturnType<typeof vi.fn> };
  backupIntegrityReport: { deleteMany: ReturnType<typeof vi.fn> };
  organization: {
    delete: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
  };
  auditLog: { create: ReturnType<typeof vi.fn> };
};

const mockGetOpenBaoClient = getOpenBaoClient as unknown as ReturnType<typeof vi.fn>;

describe('Organizations', () => {
  const app = express();
  app.use(express.json());
  app.use('/orgs', orgsRouter);
  app.use(errorHandler);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('DELETE /orgs/:orgId', () => {
    it('allows OWNER to delete the organization and its OpenBao secrets', async () => {
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'OWNER' });
      mockPrisma.service.findMany.mockResolvedValue([
        { id: 'svc-1', catalogSlug: 'postgres' },
        { id: 'svc-2', catalogSlug: 'apex' },
      ]);

      const res = await request(app).delete('/orgs/org-1');

      expect(res.status).toBe(200);
      expect(res.body.message).toBe('Organization deleted');
      expect(mockPrisma.service.findMany).toHaveBeenCalledWith({
        where: { orgId: 'org-1' },
        select: { id: true, catalogSlug: true },
      });
      const openBaoClient = await mockGetOpenBaoClient.mock.results[0].value;
      expect(openBaoClient.deleteServiceSecrets).toHaveBeenCalledTimes(2);
      expect(openBaoClient.deleteServiceSecrets).toHaveBeenCalledWith('postgres', 'svc-1');
      expect(openBaoClient.deleteServiceSecrets).toHaveBeenCalledWith('apex', 'svc-2');
      expect(mockPrisma.backup.deleteMany).toHaveBeenCalledWith({ where: { orgId: 'org-1' } });
      expect(mockPrisma.backupIntegrityReport.deleteMany).toHaveBeenCalledWith({
        where: { orgId: 'org-1' },
      });
      expect(mockPrisma.organization.delete).toHaveBeenCalledWith({ where: { id: 'org-1' } });
      expect(mockPrisma.auditLog.create).toHaveBeenCalled();
    });

    it('rejects ADMIN users', async () => {
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });

      const res = await request(app).delete('/orgs/org-1');

      expect(res.status).toBe(403);
      expect(mockPrisma.organization.delete).not.toHaveBeenCalled();
    });

    it('rejects users from a different organization', async () => {
      mockPrisma.orgMember.findUnique.mockResolvedValue(null);

      const res = await request(app).delete('/orgs/org-1');

      expect(res.status).toBe(403);
      expect(mockPrisma.organization.delete).not.toHaveBeenCalled();
    });
  });

  describe('PUT /orgs/:orgId/settings (F-P2-018)', () => {
    it('rejects unknown settings keys', async () => {
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });

      const res = await request(app).put('/orgs/org-1/settings').send({ foo: 'bar' });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Validation failed');
    });

    it('accepts known settings keys', async () => {
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });

      const res = await request(app).put('/orgs/org-1/settings').send({
        domain: 'example.com',
        defaultGateway: '10.0.0.1',
      });

      expect(res.status).toBe(200);
    });

    it('accepts auditLogRetentionDays between 1 and 365 (F-P6-008)', async () => {
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });

      const res = await request(app).put('/orgs/org-1/settings').send({
        auditLogRetentionDays: 30,
      });

      expect(res.status).toBe(200);
    });

    it('rejects auditLogRetentionDays outside 1-365 (F-P6-008)', async () => {
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });

      const res = await request(app).put('/orgs/org-1/settings').send({
        auditLogRetentionDays: 400,
      });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Validation failed');
    });
  });

  describe('GET /orgs (F-P7-005)', () => {
    it('lists organizations with pagination and limited fields', async () => {
      mockPrisma.orgMember.findMany.mockResolvedValue([{ orgId: 'org-1', role: 'ADMIN' }]);
      mockPrisma.orgMember.count.mockResolvedValue(1);
      mockPrisma.organization.findMany.mockResolvedValue([
        {
          id: 'org-1',
          name: 'Acme',
          slug: 'acme',
          plan: 'PRO',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          _count: { members: 2, servers: 3, services: 4 },
        },
      ]);

      const res = await request(app).get('/orgs');

      expect(res.status).toBe(200);
      expect(res.body.orgs).toHaveLength(1);
      expect(res.body.orgs[0].role).toBe('ADMIN');
      expect(res.body.orgs[0]._count).toEqual({ members: 2, servers: 3, services: 4 });
      expect(res.body.pagination).toEqual({ limit: 25, offset: 0, total: 1 });
    });
  });
});
