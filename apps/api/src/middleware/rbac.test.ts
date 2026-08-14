import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { Request, Response, NextFunction } from 'express';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    orgMember: {
      findUnique: vi.fn(),
    },
    server: {
      findUnique: vi.fn(),
    },
    service: {
      findUnique: vi.fn(),
    },
    serviceMember: {
      findUnique: vi.fn(),
    },
  },
}));

import { prisma } from '../lib/prisma.js';
import { requireOrg, requireServerAccess, requireServiceAccess } from './rbac.js';
import { AppError } from './error.js';

const mockPrisma = prisma as unknown as {
  orgMember: { findUnique: ReturnType<typeof vi.fn> };
  server: { findUnique: ReturnType<typeof vi.fn> };
  service: { findUnique: ReturnType<typeof vi.fn> };
  serviceMember: { findUnique: ReturnType<typeof vi.fn> };
};

function createReq(overrides: Record<string, unknown> = {}): Request {
  return {
    params: {},
    user: { userId: 'user-1', email: 'user@example.com' },
    ...overrides,
  } as unknown as Request;
}

function createRes(): Response {
  return {} as Response;
}

function createNext(): NextFunction {
  return vi.fn() as unknown as NextFunction;
}

describe('RBAC middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('requireOrg', () => {
    it('returns 401 when user is not authenticated', async () => {
      const req = createReq({ user: undefined });
      const next = createNext();

      await requireOrg('VIEWER')(req, createRes(), next);

      expect(next).toHaveBeenCalledTimes(1);
      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(401);
      expect(error.code).toBe('UNAUTHORIZED');
    });

    it('returns 400 when orgId is missing', async () => {
      const req = createReq();
      const next = createNext();

      await requireOrg('VIEWER')(req, createRes(), next);

      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(400);
      expect(error.code).toBe('ORG_REQUIRED');
    });

    it('rejects fallback to req.user.orgId when params.orgId is missing', async () => {
      const req = createReq({ user: { userId: 'user-1', orgId: 'org-1' } });
      const next = createNext();

      await requireOrg('ADMIN')(req, createRes(), next);

      expect(mockPrisma.orgMember.findUnique).not.toHaveBeenCalled();
      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(400);
      expect(error.code).toBe('ORG_REQUIRED');
    });

    it('allows platform admins to bypass', async () => {
      const req = createReq({
        user: { userId: 'admin-1', isPlatformAdmin: true },
        params: { orgId: 'org-1' },
      });
      const next = createNext();

      await requireOrg('VIEWER')(req, createRes(), next);

      expect(mockPrisma.orgMember.findUnique).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'OWNER' });
    });

    it('returns 403 when user is not an org member', async () => {
      const req = createReq({ params: { orgId: 'org-1' } });
      const next = createNext();
      mockPrisma.orgMember.findUnique.mockResolvedValue(null);

      await requireOrg('VIEWER')(req, createRes(), next);

      expect(mockPrisma.orgMember.findUnique).toHaveBeenCalledWith({
        where: { orgId_userId: { orgId: 'org-1', userId: 'user-1' } },
      });
      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe('FORBIDDEN');
    });

    it('returns 403 when role is below the required minimum', async () => {
      const req = createReq({ params: { orgId: 'org-1' } });
      const next = createNext();
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'MEMBER' });

      await requireOrg('ADMIN')(req, createRes(), next);

      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe('FORBIDDEN');
    });

    it('sets orgMember and calls next() for authorized user', async () => {
      const req = createReq({ params: { orgId: 'org-1' } });
      const next = createNext();
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });

      await requireOrg('ADMIN')(req, createRes(), next);

      expect(next).toHaveBeenCalledWith();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'ADMIN' });
    });
  });

  describe('requireServerAccess', () => {
    it('returns 400 when serverId is missing', async () => {
      const req = createReq();
      const next = createNext();

      await requireServerAccess('VIEWER')(req, createRes(), next);

      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(400);
      expect(error.code).toBe('MISSING_PARAM');
    });

    it('returns 404 when server does not exist', async () => {
      const req = createReq({ params: { id: 'server-1' } });
      const next = createNext();
      mockPrisma.server.findUnique.mockResolvedValue(null);

      await requireServerAccess('VIEWER')(req, createRes(), next);

      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(404);
      expect(error.code).toBe('NOT_FOUND');
    });

    it('allows platform admins to bypass', async () => {
      const req = createReq({
        user: { userId: 'admin-1', isPlatformAdmin: true },
        params: { id: 'server-1' },
      });
      const next = createNext();
      mockPrisma.server.findUnique.mockResolvedValue({ id: 'server-1', orgId: 'org-1' });

      await requireServerAccess('ADMIN')(req, createRes(), next);

      expect(mockPrisma.orgMember.findUnique).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'OWNER' });
    });

    it("returns 403 when user has no access to the server's organisation", async () => {
      const req = createReq({ params: { id: 'server-1' } });
      const next = createNext();
      mockPrisma.server.findUnique.mockResolvedValue({ id: 'server-1', orgId: 'org-1' });
      mockPrisma.orgMember.findUnique.mockResolvedValue(null);

      await requireServerAccess('VIEWER')(req, createRes(), next);

      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe('FORBIDDEN');
    });

    it('returns 403 when org role is below the required minimum', async () => {
      const req = createReq({ params: { id: 'server-1' } });
      const next = createNext();
      mockPrisma.server.findUnique.mockResolvedValue({ id: 'server-1', orgId: 'org-1' });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'VIEWER' });

      await requireServerAccess('ADMIN')(req, createRes(), next);

      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe('FORBIDDEN');
    });

    it('sets orgMember and calls next() for authorized user', async () => {
      const req = createReq({ params: { id: 'server-1' } });
      const next = createNext();
      mockPrisma.server.findUnique.mockResolvedValue({ id: 'server-1', orgId: 'org-1' });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });

      await requireServerAccess('ADMIN')(req, createRes(), next);

      expect(next).toHaveBeenCalledWith();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'ADMIN' });
    });
  });

  describe('requireServiceAccess', () => {
    it('returns 400 when serviceId is missing', async () => {
      const req = createReq();
      const next = createNext();

      await requireServiceAccess('VIEWER')(req, createRes(), next);

      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(400);
      expect(error.code).toBe('MISSING_PARAM');
    });

    it('returns 404 when service does not exist', async () => {
      const req = createReq({ params: { id: 'service-1' } });
      const next = createNext();
      mockPrisma.service.findUnique.mockResolvedValue(null);

      await requireServiceAccess('VIEWER')(req, createRes(), next);

      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(404);
      expect(error.code).toBe('NOT_FOUND');
    });

    it('allows platform admins to bypass', async () => {
      const req = createReq({
        user: { userId: 'admin-1', isPlatformAdmin: true },
        params: { id: 'service-1' },
      });
      const next = createNext();
      mockPrisma.service.findUnique.mockResolvedValue({ id: 'service-1', orgId: 'org-1' });

      await requireServiceAccess('ADMIN')(req, createRes(), next);

      expect(mockPrisma.orgMember.findUnique).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'OWNER' });
    });

    it('allows org OWNER/ADMIN to bypass per-service restrictions', async () => {
      const req = createReq({ params: { id: 'service-1' } });
      const next = createNext();
      mockPrisma.service.findUnique.mockResolvedValue({ id: 'service-1', orgId: 'org-1' });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });

      await requireServiceAccess('ADMIN')(req, createRes(), next);

      expect(mockPrisma.serviceMember.findUnique).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'ADMIN' });
    });

    it('checks per-service membership for MEMBER org role', async () => {
      const req = createReq({ params: { id: 'service-1' } });
      const next = createNext();
      mockPrisma.service.findUnique.mockResolvedValue({ id: 'service-1', orgId: 'org-1' });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'MEMBER' });
      mockPrisma.serviceMember.findUnique.mockResolvedValue({ id: 'sm-1', role: 'ADMIN' });

      await requireServiceAccess('ADMIN')(req, createRes(), next);

      expect(mockPrisma.serviceMember.findUnique).toHaveBeenCalledWith({
        where: { serviceId_userId: { serviceId: 'service-1', userId: 'user-1' } },
      });
      expect(next).toHaveBeenCalledWith();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'MEMBER' });
    });

    it('returns 403 when per-service role is below the required minimum', async () => {
      const req = createReq({ params: { id: 'service-1' } });
      const next = createNext();
      mockPrisma.service.findUnique.mockResolvedValue({ id: 'service-1', orgId: 'org-1' });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'MEMBER' });
      mockPrisma.serviceMember.findUnique.mockResolvedValue({ id: 'sm-1', role: 'VIEWER' });

      await requireServiceAccess('ADMIN')(req, createRes(), next);

      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe('FORBIDDEN');
    });

    it('returns 403 when user has no per-service membership', async () => {
      const req = createReq({ params: { id: 'service-1' } });
      const next = createNext();
      mockPrisma.service.findUnique.mockResolvedValue({ id: 'service-1', orgId: 'org-1' });
      mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'MEMBER' });
      mockPrisma.serviceMember.findUnique.mockResolvedValue(null);

      await requireServiceAccess('VIEWER')(req, createRes(), next);

      const error = (next as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as AppError;
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe('FORBIDDEN');
    });
  });
});
