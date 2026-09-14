import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('openid-client', () => ({
  discovery: vi.fn().mockResolvedValue({ issuer: 'https://idp.example' }),
  buildAuthorizationUrl: vi.fn((_config: unknown, params: URLSearchParams) => {
    return new URL(`https://idp.example/authorize?${params.toString()}`);
  }),
}));

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: { findUnique: vi.fn() },
}));

vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: { findFirst: vi.fn() },
}));

vi.mock('../repositories/session.js', () => ({
  sessionRepository: { create: vi.fn() },
}));

vi.mock('../repositories/user.js', () => ({
  userRepository: { findUnique: vi.fn() },
}));

import * as client from 'openid-client';
import { organizationRepository } from '../repositories/organization.js';
import { getAuthorizationUrl, isOidcEnabled, clearOidcCache } from './oidc.js';

const findUniqueMock = organizationRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
const discoveryMock = client.discovery as unknown as ReturnType<typeof vi.fn>;

const OIDC_SETTINGS = {
  oidc: {
    issuerUrl: 'https://idp.example',
    clientId: 'orch',
    clientSecret: 'topsecret',
  },
};

function orgWith(settings: unknown) {
  findUniqueMock.mockResolvedValue({ settings });
}

beforeEach(() => {
  vi.clearAllMocks();
  clearOidcCache();
  delete process.env.APP_URL;
  discoveryMock.mockResolvedValue({ issuer: 'https://idp.example' });
});

describe('isOidcEnabled', () => {
  it('is false for unknown orgs', async () => {
    findUniqueMock.mockResolvedValue(null);
    expect(await isOidcEnabled('nope')).toBe(false);
  });

  it('is false without oidc settings or with an incomplete config', async () => {
    orgWith({});
    expect(await isOidcEnabled('org-1')).toBe(false);

    orgWith({ oidc: { issuerUrl: 'https://idp.example' } });
    expect(await isOidcEnabled('org-1')).toBe(false);
  });

  it('is true with a complete config', async () => {
    orgWith(OIDC_SETTINGS);
    expect(await isOidcEnabled('org-1')).toBe(true);
  });
});

describe('getAuthorizationUrl', () => {
  it('throws when OIDC is not configured', async () => {
    orgWith({});
    await expect(getAuthorizationUrl('org-1', 'st', 'no')).rejects.toThrow(/not configured/);
  });

  it('builds the authorization URL with state, nonce and default scopes', async () => {
    orgWith(OIDC_SETTINGS);
    const url = new URL(await getAuthorizationUrl('org-1', 'state-1', 'nonce-1'));
    expect(url.searchParams.get('state')).toBe('state-1');
    expect(url.searchParams.get('nonce')).toBe('nonce-1');
    expect(url.searchParams.get('scope')).toBe('openid profile email');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:5173/auth/oidc/callback');
  });

  it('honours custom scopes, redirect URI and APP_URL', async () => {
    process.env.APP_URL = 'https://orch.armands.dev';
    orgWith({
      oidc: {
        ...OIDC_SETTINGS.oidc,
        scopes: ['openid', 'groups'],
        redirectUri: 'https://orch.armands.dev/custom-callback',
      },
    });
    const url = new URL(await getAuthorizationUrl('org-1', 's', 'n'));
    expect(url.searchParams.get('scope')).toBe('openid groups');
    expect(url.searchParams.get('redirect_uri')).toBe('https://orch.armands.dev/custom-callback');
  });

  it('discovers the provider only once per issuer/client pair', async () => {
    orgWith(OIDC_SETTINGS);
    await getAuthorizationUrl('org-1', 's1', 'n1');
    await getAuthorizationUrl('org-1', 's2', 'n2');
    expect(discoveryMock).toHaveBeenCalledTimes(1);
    expect(discoveryMock).toHaveBeenCalledWith(new URL('https://idp.example'), 'orch', 'topsecret');

    clearOidcCache();
    await getAuthorizationUrl('org-1', 's3', 'n3');
    expect(discoveryMock).toHaveBeenCalledTimes(2);
  });
});
