import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../services/oidc.js', () => ({
  getAuthorizationUrl: vi.fn(),
  handleCallback: vi.fn(),
  isOidcEnabled: vi.fn(),
  clearOidcCache: vi.fn(),
}));

vi.mock('../services/audit.js', () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  getAuditContext: vi.fn().mockReturnValue({}),
}));

vi.mock('../utils/cookies.js', () => ({
  setAuthCookies: vi.fn(),
}));

vi.mock('../lib/prisma.js', () => ({
  prisma: {},
}));

import { organizationRepository } from '../repositories/organization.js';
import {
  getAuthorizationUrl,
  handleCallback,
  isOidcEnabled,
} from '../services/oidc.js';
import { setAuthCookies } from '../utils/cookies.js';
import request from 'supertest';
import express from 'express';
import { ssoRouter } from './sso.js';

const mockOrgRepo = organizationRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockGetAuthorizationUrl = getAuthorizationUrl as unknown as ReturnType<typeof vi.fn>;
const mockHandleCallback = handleCallback as unknown as ReturnType<typeof vi.fn>;
const mockIsOidcEnabled = isOidcEnabled as unknown as ReturnType<typeof vi.fn>;
const mockSetAuthCookies = setAuthCookies as unknown as ReturnType<typeof vi.fn>;

describe('ssoRouter callback', () => {
  let app: express.Express;

  beforeEach(() => {
    vi.clearAllMocks();

    app = express();
    app.use('/sso', ssoRouter);

    mockOrgRepo.findUnique.mockResolvedValue({
      id: 'org-1',
      name: 'Test Org',
      settings: {},
    });
    mockIsOidcEnabled.mockResolvedValue(true);
    mockGetAuthorizationUrl.mockImplementation(
      (_orgId: string, state: string) => `http://idp.example/authorize?state=${state}`
    );
    mockHandleCallback.mockResolvedValue({
      user: { id: 'user-1', email: 'test@example.com' },
      accessToken: 'secret-access-token',
      refreshToken: 'secret-refresh-token',
      isNewUser: false,
    });
  });

  it('sets cookies and redirects without exposing tokens in URL', async () => {
    // Start authorization to obtain a valid state
    const authorizeRes = await request(app).get('/sso/authorize/org-1');
    expect(authorizeRes.status).toBe(302);
    const location = authorizeRes.headers.location as string;
    const stateMatch = location.match(/state=([a-f0-9]+)/);
    expect(stateMatch).toBeTruthy();
    const state = stateMatch![1];

    // Invoke the OIDC callback
    const callbackRes = await request(app)
      .get('/sso/callback')
      .query({ state, code: 'auth-code' })
      .redirects(0);

    expect(callbackRes.status).toBe(302);
    const redirectUrl = callbackRes.headers.location as string;

    // Tokens must not appear in the redirect URL
    expect(redirectUrl).not.toContain('accessToken');
    expect(redirectUrl).not.toContain('secret-access-token');
    expect(redirectUrl).not.toContain('refreshToken');
    expect(redirectUrl).not.toContain('secret-refresh-token');
    expect(redirectUrl).toMatch(/\/auth\/sso\/complete$/);

    // Backend must set HTTP-only cookies with the tokens
    expect(mockSetAuthCookies).toHaveBeenCalledWith(
      expect.any(Object),
      'secret-access-token',
      'secret-refresh-token'
    );
  });
});
