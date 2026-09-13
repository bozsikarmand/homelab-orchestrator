import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../repositories/server.js', () => ({
  serverRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../repositories/service.js', () => ({
  serviceRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../repositories/serviceMember.js', () => ({
  serviceMemberRepository: {
    findUnique: vi.fn(),
  },
}));

import { orgMemberRepository } from '../repositories/orgMember.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { serviceMemberRepository } from '../repositories/serviceMember.js';
import {
  requirePlatformAdmin,
  requireOrg,
  requireServerAccess,
  requireServiceAccess,
} from './rbac.js';
import { AppError } from './error.js';
import type { Request, Response } from 'express';

const mockOrgMemberRepo = orgMemberRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockServerRepo = serverRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockServiceRepo = serviceRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockServiceMemberRepo = serviceMemberRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};

describe('RBAC middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createReq = (overrides: Record<string, unknown> = {}): Partial<Request> => ({
    user: { userId: 'user-1', isPlatformAdmin: false },
    params: {},
    ...overrides,
  });

  const createRes = (): Partial<Response> => ({});

  const runMiddleware = async (
    middleware: (
      req: Request,
      res: Response,
      next: (err?: unknown) => void
    ) => void | Promise<void>,
    req: Partial<Request>
  ): Promise<unknown> => {
    return new Promise((resolve) => {
      middleware(req as Request, createRes() as Response, (err) => resolve(err));
    });
  };

  describe('requirePlatformAdmin', () => {
    it('allows platform admins', () => {
      const req = createReq({ user: { userId: 'admin-1', isPlatformAdmin: true } });
      const result = runMiddleware(requirePlatformAdmin, req);
      return expect(result).resolves.toBeUndefined();
    });

    it('rejects non-platform admins', () => {
      const req = createReq({ user: { userId: 'user-1', isPlatformAdmin: false } });
      const result = runMiddleware(requirePlatformAdmin, req);
      return expect(result).resolves.toEqual(expect.any(AppError));
    });
  });

  describe('requireOrg', () => {
    it('rejects unauthenticated requests', async () => {
      const req = createReq({ user: undefined });
      const err = (await runMiddleware(requireOrg(), req)) as AppError;
      expect(err.statusCode).toBe(401);
    });

    it('rejects missing orgId', async () => {
      const req = createReq();
      const err = (await runMiddleware(requireOrg(), req)) as AppError;
      expect(err.statusCode).toBe(400);
    });

    it('allows platform admins and grants OWNER role', async () => {
      const req = createReq({
        user: { userId: 'admin-1', isPlatformAdmin: true },
        params: { orgId: 'org-1' },
      });
      const err = await runMiddleware(requireOrg('OWNER'), req);
      expect(err).toBeUndefined();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'OWNER' });
    });

    it('rejects non-members', async () => {
      mockOrgMemberRepo.findUnique.mockResolvedValue(null);
      const req = createReq({ params: { orgId: 'org-1' } });
      const err = (await runMiddleware(requireOrg('VIEWER'), req)) as AppError;
      expect(err.statusCode).toBe(403);
    });

    it('rejects members with insufficient role', async () => {
      mockOrgMemberRepo.findUnique.mockResolvedValue({ role: 'VIEWER' });
      const req = createReq({ params: { orgId: 'org-1' } });
      const err = (await runMiddleware(requireOrg('ADMIN'), req)) as AppError;
      expect(err.statusCode).toBe(403);
    });

    it('allows members with sufficient role and stores orgMember', async () => {
      mockOrgMemberRepo.findUnique.mockResolvedValue({ role: 'ADMIN' });
      const req = createReq({ params: { orgId: 'org-1' } });
      const err = await runMiddleware(requireOrg('VIEWER'), req);
      expect(err).toBeUndefined();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'ADMIN' });
    });
  });

  describe('requireServerAccess', () => {
    it('rejects when server not found', async () => {
      mockServerRepo.findUnique.mockResolvedValue(null);
      const req = createReq({ params: { serverId: 'srv-1' } });
      const err = (await runMiddleware(requireServerAccess(), req)) as AppError;
      expect(err.statusCode).toBe(404);
    });

    it('allows platform admins and sets orgMember from server org', async () => {
      mockServerRepo.findUnique.mockResolvedValue({ orgId: 'org-1' });
      const req = createReq({
        user: { userId: 'admin-1', isPlatformAdmin: true },
        params: { serverId: 'srv-1' },
      });
      const err = await runMiddleware(requireServerAccess(), req);
      expect(err).toBeUndefined();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'OWNER' });
    });

    it('rejects when user is not a member of server org', async () => {
      mockServerRepo.findUnique.mockResolvedValue({ orgId: 'org-1' });
      mockOrgMemberRepo.findUnique.mockResolvedValue(null);
      const req = createReq({ params: { serverId: 'srv-1' } });
      const err = (await runMiddleware(requireServerAccess(), req)) as AppError;
      expect(err.statusCode).toBe(403);
    });

    it('rejects when user has insufficient role', async () => {
      mockServerRepo.findUnique.mockResolvedValue({ orgId: 'org-1' });
      mockOrgMemberRepo.findUnique.mockResolvedValue({ role: 'VIEWER' });
      const req = createReq({ params: { serverId: 'srv-1' } });
      const err = (await runMiddleware(requireServerAccess('ADMIN'), req)) as AppError;
      expect(err.statusCode).toBe(403);
    });
  });

  describe('requireServiceAccess', () => {
    it('rejects when service not found', async () => {
      mockServiceRepo.findUnique.mockResolvedValue(null);
      const req = createReq({ params: { serviceId: 'svc-1' } });
      const err = (await runMiddleware(requireServiceAccess(), req)) as AppError;
      expect(err.statusCode).toBe(404);
    });

    it('allows platform admins and sets orgMember from service org', async () => {
      mockServiceRepo.findUnique.mockResolvedValue({ orgId: 'org-1' });
      const req = createReq({
        user: { userId: 'admin-1', isPlatformAdmin: true },
        params: { serviceId: 'svc-1' },
      });
      const err = await runMiddleware(requireServiceAccess(), req);
      expect(err).toBeUndefined();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'OWNER' });
    });

    it('allows org OWNER/ADMIN without per-service membership', async () => {
      mockServiceRepo.findUnique.mockResolvedValue({ orgId: 'org-1' });
      mockOrgMemberRepo.findUnique.mockResolvedValue({ role: 'ADMIN' });
      const req = createReq({ params: { serviceId: 'svc-1' } });
      const err = await runMiddleware(requireServiceAccess(), req);
      expect(err).toBeUndefined();
      expect(mockServiceMemberRepo.findUnique).not.toHaveBeenCalled();
    });

    it('rejects org MEMBER without per-service membership', async () => {
      mockServiceRepo.findUnique.mockResolvedValue({ orgId: 'org-1' });
      mockOrgMemberRepo.findUnique.mockResolvedValue({ role: 'MEMBER' });
      mockServiceMemberRepo.findUnique.mockResolvedValue(null);
      const req = createReq({ params: { serviceId: 'svc-1' } });
      const err = (await runMiddleware(requireServiceAccess(), req)) as AppError;
      expect(err.statusCode).toBe(403);
    });

    it('rejects org MEMBER with insufficient service role', async () => {
      mockServiceRepo.findUnique.mockResolvedValue({ orgId: 'org-1' });
      mockOrgMemberRepo.findUnique.mockResolvedValue({ role: 'MEMBER' });
      mockServiceMemberRepo.findUnique.mockResolvedValue({ role: 'VIEWER' });
      const req = createReq({ params: { serviceId: 'svc-1' } });
      const err = (await runMiddleware(requireServiceAccess('ADMIN'), req)) as AppError;
      expect(err.statusCode).toBe(403);
    });

    it('allows org MEMBER with sufficient service role', async () => {
      mockServiceRepo.findUnique.mockResolvedValue({ orgId: 'org-1' });
      mockOrgMemberRepo.findUnique.mockResolvedValue({ role: 'MEMBER' });
      mockServiceMemberRepo.findUnique.mockResolvedValue({ role: 'ADMIN' });
      const req = createReq({ params: { serviceId: 'svc-1' } });
      const err = await runMiddleware(requireServiceAccess('VIEWER'), req);
      expect(err).toBeUndefined();
      expect(req.orgMember).toEqual({ orgId: 'org-1', role: 'MEMBER' });
    });
  });
});
