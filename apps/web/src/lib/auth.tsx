import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import { api } from './api';

// PKCE helpers for Keycloak OIDC flow
function generateCodeVerifier(): string {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return btoa(String.fromCharCode(...array))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

async function generateCodeChallengeS256(verifier: string): Promise<string> {
  const encoder = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface User {
  id: string;
  email: string;
  name: string;
  isPlatformAdmin: boolean;
}

export interface Org {
  id: string;
  name: string;
  slug: string;
  plan: string;
  role: string;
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
  mfaToken: string;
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
  verifyMfa: (mfaToken: string, code: string) => Promise<void>;
  loginWithTokens: (accessToken: string, refreshToken: string) => Promise<void>;
  register: (email: string, password: string, name: string) => Promise<void>;
  logout: () => Promise<void>;
  switchOrg: (orgId: string) => Promise<void>;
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

      // Check existing token
      const token = api.getAccessToken();
      if (!token) {
        if (!cancelled) setState((s) => ({ ...s, isLoading: false }));
        return;
      }

      try {
        const { user, orgs } = await api.get<{ user: User; orgs: Org[] }>('/auth/me');
        if (cancelled) return;
        const savedOrgId = api.getCurrentOrgId();
        const currentOrg = orgs.find((o) => o.id === savedOrgId) ?? orgs[0] ?? null;
        if (currentOrg) api.setCurrentOrg(currentOrg.id);

        setState({
          user,
          orgs,
          currentOrg,
          isAuthenticated: true,
          isLoading: false,
        });
      } catch {
        if (cancelled) return;
        api.setTokens(null);
        setState({
          user: null,
          orgs: [],
          currentOrg: null,
          isAuthenticated: false,
          isLoading: false,
        });
      }
    })();

    return () => { cancelled = true; };
  }, []);

  const login = useCallback(async (email: string, password: string): Promise<MfaChallenge | void> => {
    const data = await api.post<{
      mfaRequired?: boolean;
      mfaToken?: string;
      accessToken?: string;
      refreshToken?: string;
      user?: User;
      orgs?: Org[];
      currentOrg?: Org | null;
    }>('/auth/login', { email, password });

    // MFA challenge — return to caller
    if (data.mfaRequired && data.mfaToken) {
      return { mfaRequired: true, mfaToken: data.mfaToken };
    }

    api.setTokens({ accessToken: data.accessToken!, refreshToken: data.refreshToken! });
    const org = data.currentOrg ?? data.orgs?.[0] ?? null;
    if (org) api.setCurrentOrg(org.id);

    setState({
      user: data.user!,
      orgs: data.orgs || [],
      currentOrg: org,
      isAuthenticated: true,
      isLoading: false,
    });
  }, []);

  const verifyMfa = useCallback(async (mfaToken: string, code: string) => {
    // Temporarily set the MFA token as bearer for the verify call
    api.setTokens({ accessToken: mfaToken, refreshToken: '' });

    const data = await api.post<{
      accessToken: string;
      refreshToken: string;
      user: User;
      orgs: Org[];
      currentOrg: Org | null;
    }>('/auth/mfa-verify', { code });

    api.setTokens({ accessToken: data.accessToken, refreshToken: data.refreshToken });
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

  const loginWithTokens = useCallback(async (accessToken: string, refreshToken: string) => {
    api.setTokens({ accessToken, refreshToken });

    const { user, orgs } = await api.get<{ user: User; orgs: Org[] }>('/auth/me');
    const savedOrgId = api.getCurrentOrgId();
    const currentOrg = orgs.find((o) => o.id === savedOrgId) ?? orgs[0] ?? null;
    if (currentOrg) api.setCurrentOrg(currentOrg.id);

    setState({
      user,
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
    const state = crypto.randomUUID();
    sessionStorage.setItem('oauth_state', state);

    const redirectUri = `${window.location.origin}/auth/callback`;
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: authMode.clientId,
      redirect_uri: redirectUri,
      scope: 'openid email profile',
      state,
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

    sessionStorage.removeItem('oauth_state');
    sessionStorage.removeItem('pkce_verifier');

    if (!code || !state || state !== savedState || !codeVerifier) {
      throw new Error('Invalid OAuth callback');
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
    api.setTokens({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token || '' });

    const data = await api.post<{
      user: User;
      orgs: Org[];
      currentOrg: Org | null;
    }>('/auth/keycloak/exchange', { token: tokens.access_token });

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
      accessToken: string;
      refreshToken: string;
      user: User;
      orgs: Org[];
      currentOrg: Org | null;
    }>('/auth/register', { email, password, name });

    api.setTokens({ accessToken: data.accessToken, refreshToken: data.refreshToken });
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
    api.setTokens(null);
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
      accessToken: string;
      org: Org;
    }>('/auth/switch-org', { orgId });

    api.setTokens({ accessToken: data.accessToken, refreshToken: localStorage.getItem('refreshToken')! });
    api.setCurrentOrg(orgId);

    setState((s) => ({
      ...s,
      currentOrg: data.org,
    }));
  }, []);

  return (
    <AuthContext.Provider value={{ ...state, authMode, login, loginWithKeycloak, handleKeycloakCallback, verifyMfa, loginWithTokens, register, logout, switchOrg }}>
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
