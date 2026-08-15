import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/user.js', () => ({
  userRepository: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
    create: vi.fn(),
  },
}));

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: {
    findUnique: vi.fn().mockResolvedValue({ requireMfa: false }),
    findFirst: vi.fn(),
  },
}));

vi.mock('../repositories/mfaMethod.js', () => ({
  mfaMethodRepository: {
    count: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../services/config.js', () => ({
  ConfigService: vi.fn().mockImplementation(() => ({
    getConfig: vi.fn().mockResolvedValue({
      issuerUrl: 'https://idp.example.com',
      clientId: 'client',
      enabled: true,
    }),
  })),
}));

vi.mock('../utils/jwt.js', () => ({
  verifyBootstrapToken: vi.fn(),
  generateAccessToken: vi.fn().mockReturnValue('access'),
  generateRefreshToken: vi.fn().mockReturnValue('refresh'),
  getRefreshTokenExpiry: vi.fn().mockReturnValue(new Date()),
  hashRefreshToken: vi.fn().mockReturnValue('hashed'),
  verifyKeycloakToken: vi.fn(),
  extractKeycloakProfile: vi.fn(),
}));

import { authenticateKeycloak } from './auth.js';
import { userRepository } from '../repositories/user.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { extractKeycloakProfile, verifyKeycloakToken } from '../utils/jwt.js';
import type { Request, Response } from 'express';

const mockUserRepo = userRepository as unknown as {
  findFirst: ReturnType<typeof vi.fn>;
};
const mockOrgMemberRepo = orgMemberRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockVerifyKeycloakToken = verifyKeycloakToken as unknown as ReturnType<typeof vi.fn>;
const mockExtractProfile = extractKeycloakProfile as unknown as ReturnType<typeof vi.fn>;

describe('authenticateKeycloak org scoping (F-P2a-011)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExtractProfile.mockReturnValue({
      sub: 'kc-sub-1',
      email: 'kc@example.com',
      name: 'KC User',
      emailVerified: true,
    });
    mockUserRepo.findFirst.mockResolvedValue({
      id: 'user-1',
      email: 'kc@example.com',
      isPlatformAdmin: false,
      isActive: true,
      oidcSubject: 'kc-sub-1',
    });
  });

  const runKeycloakAuth = (req: Partial<Request>, tokenPayload: unknown) => {
    return new Promise<unknown>((resolve) => {
      mockVerifyKeycloakToken.mockResolvedValue(tokenPayload);
      authenticateKeycloak('token', 'https://idp.example.com', 'client', req as Request, (err) =>
        resolve(err)
      );
    });
  };

  it('does not auto-assign org context without org_id token claim', async () => {
    const req: Partial<Request> = { path: '/api/protected' };
    const err = await runKeycloakAuth(req, { sub: 'kc-sub-1' });
    expect(err).toBeUndefined();
    expect(req.user?.orgId).toBeUndefined();
    expect(req.user?.authMode).toBe('keycloak');
  });

  it('validates membership for org_id claim in token', async () => {
    mockOrgMemberRepo.findUnique.mockResolvedValue({ orgId: 'org-a', role: 'MEMBER' });

    const req: Partial<Request> = { path: '/api/protected' };
    const err = await runKeycloakAuth(req, { sub: 'kc-sub-1', org_id: 'org-a' });
    expect(err).toBeUndefined();
    expect(req.user?.orgId).toBe('org-a');
    expect(req.user?.orgRole).toBe('MEMBER');
  });

  it('leaves org context unset when org_id claim does not match a membership', async () => {
    mockOrgMemberRepo.findUnique.mockResolvedValue(null);

    const req: Partial<Request> = { path: '/api/protected' };
    const err = await runKeycloakAuth(req, { sub: 'kc-sub-1', org_id: 'org-b' });
    expect(err).toBeUndefined();
    expect(req.user?.orgId).toBeUndefined();
  });
});
