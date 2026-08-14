import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/user.js', () => ({
  userRepository: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
  },
}));

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
  },
}));

vi.mock('../repositories/mfaMethod.js', () => ({
  mfaMethodRepository: {
    count: vi.fn(),
  },
}));

vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock('../services/api-keys.js', () => ({
  validateApiKey: vi.fn(),
  hasScope: vi.fn(),
}));

vi.mock('../services/config.js', () => ({
  ConfigService: vi.fn().mockImplementation(() => ({
    getConfig: vi.fn().mockResolvedValue(null),
  })),
}));

import { authenticate, requireMfa } from './auth.js';
import { userRepository } from '../repositories/user.js';
import { organizationRepository } from '../repositories/organization.js';
import { mfaMethodRepository } from '../repositories/mfaMethod.js';
import { generateAccessToken } from '../utils/jwt.js';
import type { Request, Response } from 'express';

const mockUserRepo = userRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockOrgRepo = organizationRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockMfaRepo = mfaMethodRepository as unknown as {
  count: ReturnType<typeof vi.fn>;
};

describe('authenticate + requireMfa (F-P2a-005)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserRepo.findUnique.mockResolvedValue({
      id: 'user-1',
      isPlatformAdmin: false,
      isActive: true,
    });
  });

  const createReq = (token?: string, path = '/api/protected'): Partial<Request> => ({
    headers: {},
    cookies: token ? { accessToken: token } : {},
    path,
  });

  const runAuth = async (req: Partial<Request>) => {
    return new Promise<unknown>((resolve) => {
      authenticate(req as Request, {} as Response, (err) => {
        if (err) return resolve(err);
        resolve(undefined);
      });
    });
  };

  const runMfa = async (req: Partial<Request>) => {
    return new Promise<unknown>((resolve) => {
      requireMfa(req as Request, {} as Response, (err) => resolve(err));
    });
  };

  it('rejects a pre-MFA token on a protected route', async () => {
    const preMfaToken = generateAccessToken({
      userId: 'user-1',
      email: 'test@example.com',
      mfaVerified: false,
    });

    const req = createReq(preMfaToken, '/api/protected');
    const err = await runAuth(req);

    // authenticate wraps bootstrap errors as Invalid token for security, but
    // the request is still rejected.
    expect(err).toBeDefined();
  });

  it('allows a pre-MFA token only at /api/auth/mfa-verify', async () => {
    const preMfaToken = generateAccessToken({
      userId: 'user-1',
      email: 'test@example.com',
      mfaVerified: false,
    });

    const req = createReq(preMfaToken, '/api/auth/mfa-verify');
    const err = await runAuth(req);

    expect(err).toBeUndefined();
  });

  describe('requireMfa direct checks', () => {
    it('rejects when org requires MFA and the session did not verify MFA', async () => {
      mockOrgRepo.findUnique.mockResolvedValue({ requireMfa: true });
      mockMfaRepo.count.mockResolvedValue(1);

      const req = createReq(undefined, '/api/protected');
      req.user = {
        userId: 'user-1',
        email: 'test@example.com',
        orgId: 'org-1',
        orgRole: 'MEMBER',
        mfaVerified: false,
      };

      const err = await runMfa(req);
      expect(err).toBeDefined();
      expect((err as Error).message).toMatch(/Multi-factor authentication verification required/i);
    });

    it('rejects when org requires MFA but the user has no verified methods', async () => {
      mockOrgRepo.findUnique.mockResolvedValue({ requireMfa: true });
      mockMfaRepo.count.mockResolvedValue(0);

      const req = createReq(undefined, '/api/protected');
      req.user = {
        userId: 'user-1',
        email: 'test@example.com',
        orgId: 'org-1',
        orgRole: 'MEMBER',
        mfaVerified: true,
      };

      const err = await runMfa(req);
      expect(err).toBeDefined();
      expect((err as Error).message).toMatch(/Multi-factor authentication is required/i);
    });
  });

  it('allows a post-MFA token with mfaVerified=true for an MFA-required org', async () => {
    mockOrgRepo.findUnique.mockResolvedValue({ requireMfa: true });
    mockMfaRepo.count.mockResolvedValue(1);

    const token = generateAccessToken({
      userId: 'user-1',
      email: 'test@example.com',
      orgId: 'org-1',
      orgRole: 'MEMBER',
      mfaVerified: true,
    });

    const req = createReq(token, '/api/protected');
    const authErr = await runAuth(req);
    expect(authErr).toBeUndefined();

    const mfaErr = await runMfa(req);
    expect(mfaErr).toBeUndefined();
  });

  it('falls back to MFA method count for tokens without the mfaVerified claim', async () => {
    mockOrgRepo.findUnique.mockResolvedValue({ requireMfa: true });
    mockMfaRepo.count.mockResolvedValue(1);

    const token = generateAccessToken({
      userId: 'user-1',
      email: 'test@example.com',
      orgId: 'org-1',
      orgRole: 'MEMBER',
    });

    const req = createReq(token, '/api/protected');
    const authErr = await runAuth(req);
    expect(authErr).toBeUndefined();

    const mfaErr = await runMfa(req);
    expect(mfaErr).toBeUndefined();
  });

  it('allows a token when MFA is not required by the org', async () => {
    mockOrgRepo.findUnique.mockResolvedValue({ requireMfa: false });

    const token = generateAccessToken({
      userId: 'user-1',
      email: 'test@example.com',
      orgId: 'org-1',
      orgRole: 'MEMBER',
      mfaVerified: true,
    });

    const req = createReq(token, '/api/protected');
    const authErr = await runAuth(req);
    expect(authErr).toBeUndefined();

    const mfaErr = await runMfa(req);
    expect(mfaErr).toBeUndefined();
    expect(mockOrgRepo.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'org-1' } })
    );
  });
});
