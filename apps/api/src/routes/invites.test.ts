import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    invite: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    orgMember: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
  },
}));

vi.mock('../services/audit.js', () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  getAuditContext: vi.fn().mockReturnValue({}),
}));

vi.mock('../services/email.js', () => ({
  sendInviteEmail: vi.fn().mockResolvedValue(undefined),
}));

// The router applies authenticate + requireOrg('ADMIN') at the route level —
// mock both as pass-throughs that inject the test user.
vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'admin-1', orgId: 'org-1', isPlatformAdmin: false };
    next();
  },
}));

vi.mock('../middleware/rbac.js', () => ({
  requireOrg: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../utils/jwt.js', () => ({
  verifyBootstrapToken: vi.fn().mockReturnValue({ userId: 'user-1' }),
  verifyKeycloakToken: vi.fn(),
  extractKeycloakProfile: vi.fn(),
}));

import { prisma } from '../lib/prisma.js';
import request from 'supertest';
import express from 'express';
import { inviteRouter } from './invites.js';
import { errorHandler } from '../middleware/error.js';

const mockPrisma = prisma as unknown as {
  invite: {
    findFirst: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  orgMember: {
    findUnique: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
  };
  user: {
    findUnique: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
  };
};

// Simple auth mock middleware
function mockAuth(req: any, _res: any, next: any) {
  req.user = { userId: 'admin-1', orgId: 'org-1', isPlatformAdmin: false };
  next();
}

describe('Invites', () => {
  const app = express();
  app.use(express.json());
  app.use(mockAuth);
  app.use('/invites', inviteRouter);
  app.use(errorHandler);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('POST /invites/:orgId', () => {
    it('creates an invite with default MEMBER role', async () => {
      mockPrisma.invite.findFirst.mockResolvedValue(null);
      mockPrisma.invite.create.mockResolvedValue({
        id: 'invite-1',
        email: 'new@example.com',
        role: 'MEMBER',
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        org: { name: 'Test Org', slug: 'test-org' },
      });

      const res = await request(app).post('/invites/org-1').send({ email: 'new@example.com' });

      expect(res.status).toBe(201);
      expect(res.body.email).toBe('new@example.com');
      expect(res.body.role).toBe('MEMBER');
      expect(mockPrisma.invite.create).toHaveBeenCalled();
    });

    it('rejects duplicate pending invite', async () => {
      mockPrisma.invite.findFirst.mockResolvedValue({ id: 'existing' });

      const res = await request(app)
        .post('/invites/org-1')
        .send({ email: 'existing@example.com' });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INVITE_EXISTS');
    });

    it('rejects invalid email', async () => {
      const res = await request(app).post('/invites/org-1').send({ email: '' });

      expect(res.status).toBe(400);
    });
  });

  describe('GET /invites/:orgId', () => {
    it('lists invites for the org', async () => {
      mockPrisma.invite.findMany.mockResolvedValue([
        {
          id: 'i1',
          email: 'a@example.com',
          role: 'MEMBER',
          status: 'PENDING',
          invitedById: 'admin-1',
          createdAt: new Date(),
          expiresAt: new Date(),
        },
      ]);
      mockPrisma.user.findMany.mockResolvedValue([
        { id: 'admin-1', name: 'Admin', email: 'admin@example.com' },
      ]);

      const res = await request(app).get('/invites/org-1');

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body[0].email).toBe('a@example.com');
    });
  });

  describe('POST /invites/accept/:token', () => {
    it('accepts a valid invite', async () => {
      const invite = {
        id: 'invite-1',
        email: 'user@example.com',
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        orgId: 'org-1',
        role: 'MEMBER',
        org: { id: 'org-1' },
      };
      mockPrisma.invite.findUnique.mockResolvedValue(invite);
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1', email: 'user@example.com' });
      mockPrisma.orgMember.upsert.mockResolvedValue({});
      mockPrisma.invite.update.mockResolvedValue({ ...invite, status: 'ACCEPTED' });

      const res = await request(app)
        .post('/invites/accept/test-token')
        .set('Authorization', 'Bearer test-token');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('accepted');
    });

    it('returns 404 for non-existent invite', async () => {
      mockPrisma.invite.findUnique.mockResolvedValue(null);

      const res = await request(app).post('/invites/accept/bad-token');

      expect(res.status).toBe(404);
    });

    it('returns 409 for already accepted invite', async () => {
      mockPrisma.invite.findUnique.mockResolvedValue({
        id: 'invite-1',
        status: 'ACCEPTED',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });

      const res = await request(app).post('/invites/accept/test-token');

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INVITE_ALREADY_ACCEPTED');
    });
  });

  describe('DELETE /invites/:orgId/:id', () => {
    it('revokes a pending invite', async () => {
      mockPrisma.invite.findFirst.mockResolvedValue({
        id: 'invite-1',
        status: 'PENDING',
        email: 'test@example.com',
      });
      mockPrisma.invite.update.mockResolvedValue({});

      const res = await request(app).delete('/invites/org-1/invite-1');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('revoked');
    });

    it('returns 404 for non-existent invite', async () => {
      mockPrisma.invite.findFirst.mockResolvedValue(null);

      const res = await request(app).delete('/invites/org-1/bad-id');

      expect(res.status).toBe(404);
    });
  });
});
