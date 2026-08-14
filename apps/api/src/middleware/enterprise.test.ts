import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    organization: {
      findUnique: vi.fn(),
    },
    mfaMethod: {
      count: vi.fn(),
    },
  },
}));

import { prisma } from '../lib/prisma.js';
import { enforceEnterprise } from './enterprise.js';
import { AppError } from './error.js';

const mockPrisma = prisma as unknown as {
  organization: { findUnique: ReturnType<typeof vi.fn> };
  mfaMethod: { count: ReturnType<typeof vi.fn> };
};

describe('enforceEnterprise', () => {
  const middleware = enforceEnterprise();

  function makeReq(overrides: Record<string, any> = {}) {
    return {
      user: { userId: 'user-1', authMode: 'keycloak', isPlatformAdmin: false, ...overrides.user },
      params: { orgId: 'org-1', ...overrides.params },
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('allows non-enterprise orgs without checks', async () => {
    mockPrisma.organization.findUnique.mockResolvedValue({ plan: 'FREE' });
    const req = makeReq();
    const next = vi.fn();

    await middleware(req as any, {} as any, next);
    expect(next).toHaveBeenCalledWith();
  });

  it('blocks bootstrap auth for enterprise orgs', async () => {
    mockPrisma.organization.findUnique.mockResolvedValue({ plan: 'ENTERPRISE' });
    mockPrisma.mfaMethod.count.mockResolvedValue(1);
    const req = makeReq({ user: { userId: 'user-1', authMode: 'bootstrap' } });
    const next = vi.fn();

    await middleware(req as any, {} as any, next);
    expect(next).toHaveBeenCalledWith(expect.any(AppError));
    const err = next.mock.calls[0][0] as AppError;
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe('ENTERPRISE_SSO_REQUIRED');
  });

  it('blocks users without MFA for enterprise orgs', async () => {
    mockPrisma.organization.findUnique.mockResolvedValue({ plan: 'ENTERPRISE' });
    mockPrisma.mfaMethod.count.mockResolvedValue(0);
    const req = makeReq({ user: { userId: 'user-1', authMode: 'keycloak' } });
    const next = vi.fn();

    await middleware(req as any, {} as any, next);
    expect(next).toHaveBeenCalledWith(expect.any(AppError));
    const err = next.mock.calls[0][0] as AppError;
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe('ENTERPRISE_MFA_REQUIRED');
  });

  it('allows keycloak + MFA for enterprise orgs', async () => {
    mockPrisma.organization.findUnique.mockResolvedValue({ plan: 'ENTERPRISE' });
    mockPrisma.mfaMethod.count.mockResolvedValue(1);
    const req = makeReq({ user: { userId: 'user-1', authMode: 'keycloak' } });
    const next = vi.fn();

    await middleware(req as any, {} as any, next);
    expect(next).toHaveBeenCalledWith();
  });

  it('bypasses checks for platform admins', async () => {
    mockPrisma.organization.findUnique.mockResolvedValue({ plan: 'ENTERPRISE' });
    const req = makeReq({
      user: { userId: 'user-1', authMode: 'bootstrap', isPlatformAdmin: true },
    });
    const next = vi.fn();

    await middleware(req as any, {} as any, next);
    expect(next).toHaveBeenCalledWith();
    expect(mockPrisma.mfaMethod.count).not.toHaveBeenCalled();
  });

  it('returns 401 when user is not authenticated', async () => {
    const req = makeReq({ user: undefined });
    const next = vi.fn();

    await middleware(req as any, {} as any, next);
    expect(next).toHaveBeenCalledWith(expect.any(AppError));
    const err = next.mock.calls[0][0] as AppError;
    expect(err.statusCode).toBe(401);
  });
});
