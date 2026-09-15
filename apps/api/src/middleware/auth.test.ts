import { vi, describe, it, expect, beforeEach } from 'vitest';
import { AppError } from './error.js';

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/mfaMethod.js', () => ({
  mfaMethodRepository: repoMockH(['count']),
}));
vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: repoMockH(['findUnique', 'create']),
}));
vi.mock('../repositories/organization.js', () => ({
  organizationRepository: repoMockH(['findUnique', 'findFirst']),
}));
vi.mock('../repositories/user.js', () => ({
  userRepository: repoMockH(['findUnique', 'findFirst', 'create']),
}));

const jwtMock = vi.hoisted(() => ({
  verifyBootstrapToken: vi.fn(),
  verifyKeycloakToken: vi.fn(),
  extractKeycloakProfile: vi.fn(),
}));

vi.mock('../utils/jwt.js', () => jwtMock);

const apiKeysMock = vi.hoisted(() => ({
  validateApiKey: vi.fn(),
  hasScope: vi.fn(),
  ApiKeyRateLimitError: class ApiKeyRateLimitError extends Error {},
}));

const { ApiKeyRateLimitError } = apiKeysMock;

vi.mock('../services/api-keys.js', () => apiKeysMock);

const cacheMock = vi.hoisted(() => ({
  cacheGet: vi.fn(),
  cacheSet: vi.fn(),
  cacheDel: vi.fn(),
}));
vi.mock('../lib/cache.js', () => cacheMock);

const configMock = vi.hoisted(() => ({
  getConfig: vi.fn(),
}));
vi.mock('../services/config.js', () => ({
  ConfigService: class {
    getConfig = configMock.getConfig;
  },
  getConfigService: vi.fn(),
  encryptAsync: vi.fn(),
  decryptAsync: vi.fn(),
}));

vi.mock('../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

vi.mock('./requestLogger.js', () => ({
  reqContext: { getStore: () => undefined },
}));

import { userRepository } from '../repositories/user.js';
import { organizationRepository } from '../repositories/organization.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { validateApiKey, ApiKeyRateLimitError } from '../services/api-keys.js';
import { authenticate, authenticateKeycloak, requirePlatformAdmin } from './auth.js';

const users = userRepository as any;
const orgs = organizationRepository as any;
const orgMembers = orgMemberRepository as any;

function runAuthenticate(req: any): Promise<{ err?: AppError }> {
  return new Promise((resolve) => {
    authenticate(req, {} as any, (err?: AppError) => resolve({ err }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('authenticate middleware', () => {
  it('rejects requests without any token', async () => {
    const { err } = await runAuthenticate({ headers: {} });
    expect(err).toBeInstanceOf(AppError);
    expect(err!.statusCode).toBe(401);
    expect(err!.code).toBe('UNAUTHORIZED');
  });

  it('accepts a bearer token and populates req.user', async () => {
    jwtMock.verifyBootstrapToken.mockReturnValue({
      userId: 'user-1',
      email: 'a@b.co',
      orgId: 'org-1',
      orgRole: 'ADMIN',
      mfaVerified: true,
    });
    users.findUnique.mockResolvedValue({ isPlatformAdmin: true, isActive: true });
    orgs.findUnique.mockResolvedValue({ requireMfa: false });

    const req: any = { headers: { authorization: 'Bearer good-token' }, path: '/api/services' };
    const { err } = await runAuthenticate(req);

    expect(err).toBeUndefined();
    expect(req.user).toEqual(
      expect.objectContaining({ userId: 'user-1', isPlatformAdmin: true, authMode: 'bootstrap' })
    );
  });

  it('rejects tokens for inactive users', async () => {
    jwtMock.verifyBootstrapToken.mockReturnValue({ userId: 'user-1', mfaVerified: true });
    users.findUnique.mockResolvedValue({ isPlatformAdmin: false, isActive: false });

    const { err } = await runAuthenticate({
      headers: { authorization: 'Bearer dead-token' },
    });

    expect(err!.statusCode).toBe(401);
  });

  it('confines pre-MFA tokens to the mfa-verify endpoint', async () => {
    jwtMock.verifyBootstrapToken.mockReturnValue({
      userId: 'user-1',
      mfaVerified: false,
      orgId: 'org-1',
    });
    users.findUnique.mockResolvedValue({ isPlatformAdmin: false, isActive: true });

    const confined = await runAuthenticate({
      headers: { authorization: 'Bearer pre-mfa' },
      path: '/api/services',
      originalUrl: '/api/services',
    });
    expect(confined.err).toBeInstanceOf(AppError);
    expect(confined.err!.code).toBe('MFA_REQUIRED');

    // same token on the mfa-verify endpoint is allowed through
    orgs.findUnique.mockResolvedValue({ requireMfa: false });
    const allowedReq: any = {
      headers: { authorization: 'Bearer pre-mfa' },
      path: '/api/auth/mfa-verify',
      originalUrl: '/api/auth/mfa-verify',
    };
    const allowed = await runAuthenticate(allowedReq);
    expect(allowed.err).toBeUndefined();
    expect(allowedReq.user.userId).toBe('user-1');
  });

  it('maps expired keycloak tokens to a TOKEN_EXPIRED 401', async () => {
    jwtMock.verifyBootstrapToken.mockImplementation(() => {
      throw new Error('not a bootstrap token');
    });
    // the real cacheGet JSON-parses — return the object directly
    cacheMock.cacheGet.mockResolvedValue({
      mode: 'keycloak',
      issuerUrl: 'https://sso',
      clientId: 'app',
    });
    const expired = new Error('jwt expired') as any;
    expired.name = 'TokenExpiredError';
    jwtMock.verifyKeycloakToken.mockImplementation(() => {
      throw expired;
    });

    const { err } = await runAuthenticate({
      headers: { authorization: 'Bearer expired-kc' },
    });

    expect(err!.statusCode).toBe(401);
    expect(err!.code).toBe('TOKEN_EXPIRED');
  });

  it('falls back to an invalid-token error when bootstrap verification fails', async () => {
    jwtMock.verifyBootstrapToken.mockImplementation(() => {
      throw new Error('bad signature');
    });
    cacheMock.cacheGet.mockResolvedValue({ mode: 'bootstrap' });

    const { err } = await runAuthenticate({
      headers: { authorization: 'Bearer garbage' },
    });

    expect(err!.statusCode).toBe(401);
    expect(err!.code).toBe('INVALID_TOKEN');
  });

  it('requires MFA when the org enforces it and the user has no method', async () => {
    jwtMock.verifyBootstrapToken.mockReturnValue({
      userId: 'user-1',
      mfaVerified: true,
      orgId: 'org-1',
    });
    users.findUnique.mockResolvedValue({ isPlatformAdmin: false, isActive: true });
    orgs.findUnique.mockResolvedValue({ requireMfa: true });
    const { mfaMethodRepository } = await import('../repositories/mfaMethod.js');
    (mfaMethodRepository as any).count.mockResolvedValue(0);

    const { err } = await runAuthenticate({
      headers: { authorization: 'Bearer no-mfa' },
      path: '/api/services',
    });

    expect(err!.code).toBe('MFA_REQUIRED');
    expect(err!.statusCode).toBe(403);
  });
});

describe('requirePlatformAdmin', () => {
  it('passes platform admins and throws FORBIDDEN for everyone else', () => {
    const next = vi.fn();
    requirePlatformAdmin({ user: { isPlatformAdmin: true } } as any, {} as any, next);
    expect(next).toHaveBeenCalledWith();

    next.mockClear();
    expect(() =>
      requirePlatformAdmin({ user: { isPlatformAdmin: false } } as any, {} as any, next)
    ).toThrowError(expect.objectContaining({ statusCode: 403, code: 'FORBIDDEN' }));
    expect(next).not.toHaveBeenCalled();
  });
});

describe('authenticateKeycloak', () => {
  function primeProfile(overrides: Record<string, unknown> = {}) {
    jwtMock.verifyKeycloakToken.mockResolvedValue({ sub: 'oidc-1', org_id: 'org-9' });
    jwtMock.extractKeycloakProfile.mockReturnValue({
      sub: 'oidc-1',
      email: 'sso@example.com',
      emailVerified: true,
      name: 'SSO User',
      ...overrides,
    });
  }

  // authenticateKeycloak throws AppErrors directly (the authenticate
  // wrapper catches them) — capture both throw and next(err) paths
  async function run(token = 'kc-token'): Promise<{ err?: AppError; req: any }> {
    const req: any = { headers: {}, path: '/api/services' };
    try {
      await authenticateKeycloak(token, 'https://sso', 'app', req, (err?: AppError) => {
        if (err) throw err;
      });
      return { req };
    } catch (err: any) {
      return { err, req };
    }
  }

  it('rejects unverified and missing emails', async () => {
    primeProfile({ emailVerified: false });
    expect((await run()).err?.code).toBe('EMAIL_NOT_VERIFIED');

    primeProfile({ email: undefined });
    expect((await run()).err?.code).toBe('EMAIL_MISSING');
  });

  it('authenticates existing OIDC-linked users', async () => {
    primeProfile();
    users.findFirst.mockResolvedValue({
      id: 'user-1',
      email: 'sso@example.com',
      isPlatformAdmin: false,
      isActive: true,
      oidcSubject: 'oidc-1',
    });
    orgMembers.findUnique.mockResolvedValue({ orgId: 'org-9', role: 'VIEWER' });
    orgs.findUnique.mockResolvedValue({ requireMfa: false });

    const { err, req } = await run();

    expect(err).toBeUndefined();
    expect(req.user).toEqual(
      expect.objectContaining({
        userId: 'user-1',
        orgId: 'org-9',
        orgRole: 'VIEWER',
        authMode: 'keycloak',
      })
    );
  });

  it('auto-provisions unknown users into the default org', async () => {
    primeProfile();
    users.findFirst.mockResolvedValue(null);
    users.create.mockResolvedValue({
      id: 'user-new',
      email: 'sso@example.com',
      isPlatformAdmin: false,
      isActive: true,
    });
    orgs.findFirst.mockResolvedValue({ id: 'org-default', slug: 'default' });
    orgMembers.create.mockResolvedValue({});

    const { req, err } = await run();

    expect(users.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ email: 'sso@example.com', oidcSubject: 'oidc-1' }),
      select: expect.anything(),
    });
    expect(orgMembers.create).toHaveBeenCalledWith({
      data: { orgId: 'org-default', userId: 'user-new', role: 'MEMBER' },
    });
    expect(err).toBeUndefined();
    expect(req.user.userId).toBe('user-new');
  });

  it('rejects disabled accounts and ignores unknown org claims', async () => {
    primeProfile();
    users.findFirst.mockResolvedValue({ id: 'user-1', isActive: false });
    expect((await run()).err?.code).toBe('ACCOUNT_DISABLED');

    primeProfile();
    users.findFirst.mockResolvedValue({ id: 'user-1', isActive: true, isPlatformAdmin: true });
    orgMembers.findUnique.mockResolvedValue(null); // no membership for org-9
    const { req } = await run();
    expect(req.user.orgId).toBeUndefined();
  });
});

describe('authenticate via API key', () => {
  it('rejects invalid keys and maps rate limiting to 429', async () => {
    validateApiKey.mockResolvedValue(null);
    let { err } = await runAuthenticate({
      headers: { authorization: 'Bearer ho_live_invalid' },
    });
    expect(err?.code).toBe('INVALID_API_KEY');

    validateApiKey.mockRejectedValue(new ApiKeyRateLimitError('slow down'));
    ({ err } = await runAuthenticate({
      headers: { authorization: 'Bearer ho_live_ratelimited' },
    }));
    expect(err?.statusCode).toBe(429);
    expect(err?.code).toBe('RATE_LIMITED');
  });

  it('populates req.user with scopes and membership role', async () => {
    validateApiKey.mockResolvedValue({
      userId: 'user-1',
      orgId: 'org-1',
      scopes: ['services:read'],
    });
    users.findUnique.mockResolvedValue({ email: 'a@b.co', isActive: true, isPlatformAdmin: false });
    orgMembers.findUnique.mockResolvedValue({ role: 'MEMBER' });

    const req: any = { headers: { authorization: 'Bearer ho_live_validkey' } };
    const { err } = await runAuthenticate(req);

    expect(err).toBeUndefined();
    expect(req.user).toEqual({
      userId: 'user-1',
      email: 'a@b.co',
      orgId: 'org-1',
      orgRole: 'MEMBER',
      isPlatformAdmin: false,
      isApiKey: true,
      apiKeyScopes: ['services:read'],
    });
  });

  it('rejects keys whose owner is disabled', async () => {
    validateApiKey.mockResolvedValue({ userId: 'user-1', orgId: 'org-1', scopes: [] });
    users.findUnique.mockResolvedValue({ isActive: false });

    const { err } = await runAuthenticate({
      headers: { authorization: 'Bearer ho_live_disabled' },
    });
    expect(err?.code).toBe('ACCOUNT_DISABLED');
  });
});
