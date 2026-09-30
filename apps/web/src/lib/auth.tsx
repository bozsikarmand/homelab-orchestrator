import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import { api } from './api';

// PKCE helpers for Keycloak OIDC flow
function generateCodeVerifier(): string {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return btoa(String.fromCharCode(...array))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

async function generateCodeChallengeS256(verifier: string): Promise<string> {
  const encoder = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface User {
  id: string;
  email: string;
  name: string;
  isPlatformAdmin: boolean;
  mfaEnrolled?: boolean;
}

export interface Org {
  id: string;
  name: string;
  slug: string;
  plan: string;
  role: string;
  requireMfa?: boolean;
  acmeEmail?: string | null;
  acmeEnabled?: boolean;
  monthlyBudget?: string | number | null;
  budgetCurrency?: string | null;
  quietHoursEnabled?: boolean;
  quietHoursStart?: number | null;
  quietHoursEnd?: number | null;
  samlEnabled?: boolean;
  samlEntityId?: string | null;
  samlMetadataUrl?: string | null;
  enforceSso?: boolean;
}

interface AuthState {
  user: User | null;
  orgs: Org[];
  currentOrg: Org | null;
  isAuthenticated: boolean;
  isLoading: boolean;
}

export interface MfaChallenge {
  mfaRequired: true;
}

export interface AuthMode {
  mode: 'bootstrap' | 'keycloak';
  issuerUrl?: string;
  clientId?: string;
  realm?: string;
}

interface AuthContextType extends AuthState {
  authMode: AuthMode;
  login: (email: string, password: string) => Promise<MfaChallenge | void>;
  loginWithKeycloak: () => Promise<void>;
  handleKeycloakCallback: () => Promise<void>;
  verifyMfa: (code: string) => Promise<void>;
  loginWithTokens: (accessToken: string, refreshToken: string) => Promise<void>;
  register: (email: string, password: string, name: string) => Promise<void>;
  logout: () => Promise<void>;
  switchOrg: (orgId: string) => Promise<void>;
  /** Re-fetch /auth/me and merge into state (e.g. after MFA enrollment). */
  refreshUser: () => Promise<void>;
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

const AuthContext = createContext<AuthContextType | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    orgs: [],
    currentOrg: null,
    isAuthenticated: false,
    isLoading: true,
  });
  const [authMode, setAuthMode] = useState<AuthMode>({ mode: 'bootstrap' });

  // Fetch auth mode + check existing token on mount
  useEffect(() => {
    let cancelled = false;

    (async () => {
      // Fetch auth mode from API
      try {
        const mode = await api.get<AuthMode>('/auth/mode');
        if (!cancelled) setAuthMode(mode);
      } catch {
        // Default to bootstrap if API unreachable
      }

      // Check existing session via cookie (no token in JS needed)
      try {
        // /auth/me returns { user, orgs, ... } — see loginWithTokens for why
        // the envelope must be unwrapped here.
        const data = await api.get<{ user: User; orgs: Org[]; currentOrg?: Org }>('/auth/me');
        if (cancelled) return;
        api.setAuthenticated(true);
        const orgs = data.orgs;
        const savedOrgId = api.getCurrentOrgId();
        const currentOrg = orgs.find((o) => o.id === savedOrgId) ?? orgs[0] ?? null;
        if (currentOrg) api.setCurrentOrg(currentOrg.id);

        setState({
          user: data.user,
          orgs,
          currentOrg,
          isAuthenticated: true,
          isLoading: false,
        });
      } catch {
        if (cancelled) return;
        api.setAuthenticated(false);
        setState({
          user: null,
          orgs: [],
          currentOrg: null,
          isAuthenticated: false,
          isLoading: false,
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(
    async (email: string, password: string): Promise<MfaChallenge | void> => {
      const data = await api.post<{
        mfaRequired?: boolean;
        accessToken?: string;
        refreshToken?: string;
        user?: User;
        orgs?: Org[];
        currentOrg?: Org | null;
      }>('/auth/login', { email, password });

      // MFA challenge — return to caller
      if (data.mfaRequired) {
        return { mfaRequired: true };
      }

      api.setAuthenticated(true);
      const org = data.currentOrg ?? data.orgs?.[0] ?? null;
      if (org) api.setCurrentOrg(org.id);

      setState({
        user: data.user!,
        orgs: data.orgs || [],
        currentOrg: org,
        isAuthenticated: true,
        isLoading: false,
      });
    },
    []
  );

  const verifyMfa = useCallback(async (code: string) => {
    api.setAuthenticated(true);

    const data = await api.post<{
      user: User;
      orgs: Org[];
      currentOrg: Org | null;
    }>('/auth/mfa-verify', { code });

    api.setAuthenticated(true);
    const org = data.currentOrg ?? data.orgs[0] ?? null;
    if (org) api.setCurrentOrg(org.id);

    setState({
      user: data.user,
      orgs: data.orgs,
      currentOrg: org,
      isAuthenticated: true,
      isLoading: false,
    });
  }, []);

  const loginWithTokens = useCallback(async (_accessToken: string, _refreshToken: string) => {
    api.setAuthenticated(true);

    // /auth/me returns { user, orgs, currentOrg, mfaEnrolled } — storing the
    // whole envelope as `user` left user.id undefined, which disabled every
    // userId-gated query (e.g. the security page's MFA section never fetched
    // /api/mfa) and hid the user email from the layout (found by the first
    // real e2e run, 2026-09-30).
    const data = await api.get<{ user: User; orgs: Org[]; currentOrg?: Org }>('/auth/me');
    const orgs = data.orgs;
    const savedOrgId = api.getCurrentOrgId();
    const currentOrg = orgs.find((o) => o.id === savedOrgId) ?? orgs[0] ?? null;
    if (currentOrg) api.setCurrentOrg(currentOrg.id);

    setState({
      user: data.user,
      orgs,
      currentOrg,
      isAuthenticated: true,
      isLoading: false,
    });
  }, []);

  // --- Keycloak PKCE flow ---

  const loginWithKeycloak = useCallback(async () => {
    if (authMode.mode !== 'keycloak' || !authMode.issuerUrl || !authMode.clientId) return;

    // Generate PKCE challenge
    const codeVerifier = generateCodeVerifier();
    sessionStorage.setItem('pkce_verifier', codeVerifier);

    const codeChallenge = await generateCodeChallengeS256(codeVerifier);
    const state = `${Date.now()}.${crypto.randomUUID()}`;
    const nonce = crypto.randomUUID();
    sessionStorage.setItem('oauth_state', state);
    sessionStorage.setItem('oidc_nonce', nonce);

    const redirectUri = `${window.location.origin}/auth/callback`;
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: authMode.clientId,
      redirect_uri: redirectUri,
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    window.location.href = `${authMode.issuerUrl}/protocol/openid-connect/auth?${params}`;
  }, [authMode]);

  const handleKeycloakCallback = useCallback(async () => {
    if (authMode.mode !== 'keycloak' || !authMode.issuerUrl || !authMode.clientId) return;

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const savedState = sessionStorage.getItem('oauth_state');
    const codeVerifier = sessionStorage.getItem('pkce_verifier');
    const savedNonce = sessionStorage.getItem('oidc_nonce');

    sessionStorage.removeItem('oauth_state');
    sessionStorage.removeItem('pkce_verifier');
    sessionStorage.removeItem('oidc_nonce');

    if (!code || !state || state !== savedState || !codeVerifier) {
      throw new Error('Invalid OAuth callback');
    }

    // Reject stale state (> 10 minutes old)
    const stateTimestamp = parseInt(state.split('.')[0], 10);
    if (isNaN(stateTimestamp) || Date.now() - stateTimestamp > 10 * 60 * 1000) {
      throw new Error('OAuth state expired');
    }

    // Exchange code for tokens at Keycloak
    const redirectUri = `${window.location.origin}/auth/callback`;
    const tokenRes = await fetch(`${authMode.issuerUrl}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: authMode.clientId,
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
    });

    if (!tokenRes.ok) {
      throw new Error('Token exchange failed');
    }

    const tokens = await tokenRes.json();

    // Send Keycloak access token to our API for user provisioning
    api.setAuthenticated(true);

    const data = await api.post<{
      user: User;
      orgs: Org[];
      currentOrg: Org | null;
    }>('/auth/keycloak/exchange', {
      token: tokens.access_token,
      idToken: tokens.id_token,
      nonce: savedNonce,
    });

    const org = data.currentOrg ?? data.orgs[0] ?? null;
    if (org) api.setCurrentOrg(org.id);

    setState({
      user: data.user,
      orgs: data.orgs,
      currentOrg: org,
      isAuthenticated: true,
      isLoading: false,
    });
  }, [authMode]);

  const register = useCallback(async (email: string, password: string, name: string) => {
    const data = await api.post<{
      user: User;
      orgs: Org[];
      currentOrg: Org | null;
    }>('/auth/register', { email, password, name });

    api.setAuthenticated(true);
    const org = data.currentOrg ?? data.orgs[0] ?? null;
    if (org) api.setCurrentOrg(org.id);

    setState({
      user: data.user,
      orgs: data.orgs,
      currentOrg: org,
      isAuthenticated: true,
      isLoading: false,
    });
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // ignore
    }
    api.setAuthenticated(false);
    api.setCurrentOrg(null);
    setState({
      user: null,
      orgs: [],
      currentOrg: null,
      isAuthenticated: false,
      isLoading: false,
    });
  }, []);

  const switchOrg = useCallback(async (orgId: string) => {
    const data = await api.post<{
      currentOrg: Org;
    }>('/auth/switch-org', { orgId });

    api.setAuthenticated(true);
    api.setCurrentOrg(orgId);

    setState((s) => ({
      ...s,
      currentOrg: data.currentOrg,
    }));
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      // /auth/me returns { user, orgs, ... } — unwrap; storing the envelope
      // breaks every user?.id consumer (MFA section query, layout email).
      const data = await api.get<{ user: User; orgs: Org[] }>('/auth/me');
      setState((prev) => ({ ...prev, user: data.user, orgs: data.orgs ?? prev.orgs }));
    } catch {
      // Session lost or API unreachable — keep current state; auth guards
      // will redirect on the next navigation if the session is really gone.
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        ...state,
        authMode,
        login,
        loginWithKeycloak,
        handleKeycloakCallback,
        verifyMfa,
        loginWithTokens,
        register,
        logout,
        switchOrg,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
