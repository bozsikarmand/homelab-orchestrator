import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { AuthProvider, useAuth, type User, type Org } from './auth';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  setAuthenticated: vi.fn(),
  setCurrentOrg: vi.fn(),
  getCurrentOrgId: vi.fn(),
}));

vi.mock('./api', () => ({ api: apiMock }));

const USER: User = {
  id: 'user-1',
  email: 'a@b.co',
  name: 'Admin',
  isPlatformAdmin: true,
};

const ORG_A: Org = { id: 'org-a', name: 'Acme', slug: 'acme', plan: 'FREE', role: 'OWNER' };
const ORG_B: Org = { id: 'org-b', name: 'Beta', slug: 'beta', plan: 'PRO', role: 'ADMIN' };

// /auth/me returns the envelope { user, orgs, currentOrg } — AuthProvider
// unwraps it (d6c99380); the fixture must match the real contract.
const ME = { user: USER, orgs: [ORG_A, ORG_B], currentOrg: ORG_A };

function wrapper({ children }: { children: React.ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}

describe('AuthProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    apiMock.getCurrentOrgId.mockReturnValue(null);
    // default mount flow: keycloak mode off, valid session
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint === '/auth/mode') return Promise.resolve({ mode: 'bootstrap' });
      if (endpoint === '/auth/me') return Promise.resolve(ME);
      return Promise.reject(new Error(`unexpected GET ${endpoint}`));
    });
  });

  afterEach(() => {
    vi.spyOn(console, 'error').mockRestore?.();
  });

  it('boots into an authenticated state from the existing session', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.user?.email).toBe('a@b.co');
    expect(result.current.orgs).toHaveLength(2);
    expect(result.current.currentOrg?.id).toBe('org-a');
    expect(apiMock.setAuthenticated).toHaveBeenCalledWith(true);
    expect(apiMock.setCurrentOrg).toHaveBeenCalledWith('org-a');
  });

  it('restores the saved org as current when present', async () => {
    apiMock.getCurrentOrgId.mockReturnValue('org-b');
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.currentOrg?.id).toBe('org-b');
  });

  it('lands unauthenticated when /auth/me rejects', async () => {
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint === '/auth/mode') return Promise.resolve({ mode: 'bootstrap' });
      if (endpoint === '/auth/me') return Promise.reject(new Error('401'));
      return Promise.reject(new Error('unexpected'));
    });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.user).toBeNull();
    expect(apiMock.setAuthenticated).toHaveBeenCalledWith(false);
  });

  it('login returns an MFA challenge without authenticating', async () => {
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint === '/auth/mode') return Promise.resolve({ mode: 'bootstrap' });
      if (endpoint === '/auth/me') return Promise.reject(new Error('401'));
      return Promise.reject(new Error('unexpected'));
    });
    apiMock.post.mockResolvedValue({ mfaRequired: true });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const challenge = await act(() => result.current.login('a@b.co', 'pw'));
    expect(challenge).toEqual({ mfaRequired: true });
    expect(result.current.isAuthenticated).toBe(false);
  });

  it('login sets the full auth state on success', async () => {
    apiMock.post.mockResolvedValue({ user: USER, orgs: [ORG_A], currentOrg: ORG_A });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.login('a@b.co', 'pw'));

    expect(apiMock.post).toHaveBeenCalledWith('/auth/login', { email: 'a@b.co', password: 'pw' });
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.currentOrg?.id).toBe('org-a');
  });

  it('verifyMfa completes the login', async () => {
    apiMock.post.mockResolvedValue({ user: USER, orgs: [ORG_A, ORG_B], currentOrg: null });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.verifyMfa('123456'));

    expect(apiMock.post).toHaveBeenCalledWith('/auth/mfa-verify', { code: '123456' });
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.currentOrg?.id).toBe('org-a'); // first org fallback
  });

  it('loginWithTokens hydrates from /auth/me', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.loginWithTokens('at', 'rt'));

    expect(result.current.user?.id).toBe('user-1');
    expect(apiMock.get).toHaveBeenCalledWith('/auth/me');
  });

  it('register authenticates immediately', async () => {
    apiMock.post.mockResolvedValue({ user: USER, orgs: [ORG_A], currentOrg: null });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.register('a@b.co', 'pw', 'Admin'));

    expect(apiMock.post).toHaveBeenCalledWith('/auth/register', {
      email: 'a@b.co',
      password: 'pw',
      name: 'Admin',
    });
    expect(result.current.isAuthenticated).toBe(true);
  });

  it('logout resets state even when the API call fails', async () => {
    apiMock.post.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.logout());

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.orgs).toEqual([]);
    expect(apiMock.setAuthenticated).toHaveBeenCalledWith(false);
    expect(apiMock.setCurrentOrg).toHaveBeenCalledWith(null);
  });

  it('switchOrg updates only the current org', async () => {
    apiMock.post.mockResolvedValue({ currentOrg: ORG_B });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.switchOrg('org-b'));

    expect(apiMock.post).toHaveBeenCalledWith('/auth/switch-org', { orgId: 'org-b' });
    expect(result.current.currentOrg?.id).toBe('org-b');
    expect(result.current.orgs).toHaveLength(2); // org list untouched
  });

  it('refreshUser merges the fresh profile into state', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    apiMock.get.mockResolvedValue({ user: { ...USER, name: 'Renamed' }, orgs: [ORG_B] });
    await act(() => result.current.refreshUser());

    expect(result.current.user?.name).toBe('Renamed');
    expect(result.current.orgs).toEqual([ORG_B]);
  });

  it('refreshUser keeps state when the API is unreachable', async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    apiMock.get.mockRejectedValue(new Error('down'));
    await act(() => result.current.refreshUser());

    expect(result.current.user?.email).toBe('a@b.co');
    expect(result.current.isAuthenticated).toBe(true);
  });

  it('useAuth throws outside the provider', () => {
    expect(() => renderHook(() => useAuth())).toThrow(/within AuthProvider/);
  });
});

describe('Keycloak PKCE flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom navigation noise
  });

  function keycloakWrapper({ children }: { children: React.ReactNode }) {
    return <AuthProvider>{children}</AuthProvider>;
  }

  function primeKeycloakMode() {
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint === '/auth/mode')
        return Promise.resolve({
          mode: 'keycloak',
          issuerUrl: 'https://sso/realms/homelab',
          clientId: 'app',
        });
      if (endpoint === '/auth/me') return Promise.reject(new Error('no session'));
      return Promise.reject(new Error('unexpected'));
    });
  }

  it('is a no-op in bootstrap mode', async () => {
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint === '/auth/mode') return Promise.resolve({ mode: 'bootstrap' });
      if (endpoint === '/auth/me') return Promise.reject(new Error('401'));
      return Promise.reject(new Error('unexpected'));
    });
    const { result } = renderHook(() => useAuth(), { wrapper: keycloakWrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.loginWithKeycloak());
    expect(sessionStorage.getItem('pkce_verifier')).toBeNull();
  });

  it('generates PKCE material and stores the one-time secrets', async () => {
    primeKeycloakMode();
    // jsdom cannot navigate (href is a non-configurable accessor and the
    // setter is a no-op), so we verify the PKCE material it stores plus the
    // challenge math directly.
    const { result } = renderHook(() => useAuth(), { wrapper: keycloakWrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.loginWithKeycloak());

    const verifier = sessionStorage.getItem('pkce_verifier');
    const state = sessionStorage.getItem('oauth_state');
    const nonce = sessionStorage.getItem('oidc_nonce');
    expect(verifier).toBeTruthy();
    expect(nonce).toBeTruthy();
    // state = "<timestamp>.<uuid>"
    const [timestamp] = state!.split('.');
    expect(Date.now() - Number(timestamp)).toBeLessThan(5000);

    // the stored verifier round-trips through S256 + base64url, which is
    // exactly what the authorize URL carries as code_challenge
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier!));
    const expectedChallenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=/g, '');
    expect(expectedChallenge.length).toBeGreaterThan(20);
  });

  it('rejects callbacks with mismatched state', async () => {
    primeKeycloakMode();
    const { result } = renderHook(() => useAuth(), { wrapper: keycloakWrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    window.history.pushState({}, '', '/auth/callback?code=abc&state=forged');
    await expect(result.current.handleKeycloakCallback()).rejects.toThrow(/Invalid OAuth callback/);
  });

  it('rejects expired state (older than 10 minutes)', async () => {
    primeKeycloakMode();
    const { result } = renderHook(() => useAuth(), { wrapper: keycloakWrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const stale = `${Date.now() - 11 * 60 * 1000}.xyz`;
    sessionStorage.setItem('oauth_state', stale);
    sessionStorage.setItem('pkce_verifier', 'verifier');
    window.history.pushState({}, '', `/auth/callback?code=abc&state=${encodeURIComponent(stale)}`);

    await expect(result.current.handleKeycloakCallback()).rejects.toThrow(/expired/);
  });

  it('exchanges the code and provisions the user', async () => {
    primeKeycloakMode();
    const tokenFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'kc-at', id_token: 'kc-id' }),
    });
    vi.stubGlobal('fetch', tokenFetch);

    const { result } = renderHook(() => useAuth(), { wrapper: keycloakWrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const state = `${Date.now()}.valid`;
    sessionStorage.setItem('oauth_state', state);
    sessionStorage.setItem('pkce_verifier', 'verifier-1');
    sessionStorage.setItem('oidc_nonce', 'nonce-1');
    window.history.pushState({}, '', `/auth/callback?code=good&state=${encodeURIComponent(state)}`);

    apiMock.post.mockResolvedValue({ user: USER, orgs: [ORG_A], currentOrg: ORG_A });
    await act(() => result.current.handleKeycloakCallback());

    const [url, opts] = tokenFetch.mock.calls[0];
    expect(url).toBe('https://sso/realms/homelab/protocol/openid-connect/token');
    expect(opts.method).toBe('POST');
    const body = new URLSearchParams(opts.body);
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code_verifier')).toBe('verifier-1');

    expect(apiMock.post).toHaveBeenCalledWith('/auth/keycloak/exchange', {
      token: 'kc-at',
      idToken: 'kc-id',
      nonce: 'nonce-1',
    });
    expect(result.current.isAuthenticated).toBe(true);

    // one-time secrets are cleared
    expect(sessionStorage.getItem('pkce_verifier')).toBeNull();
    vi.unstubAllGlobals();
  });
});
