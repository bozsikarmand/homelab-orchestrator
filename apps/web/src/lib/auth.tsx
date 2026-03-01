import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import { api } from './api';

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

interface AuthContextType extends AuthState {
  login: (email: string, password: string) => Promise<MfaChallenge | void>;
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

  // Check existing token on mount
  useEffect(() => {
    const token = api.getAccessToken();
    if (!token) {
      setState((s) => ({ ...s, isLoading: false }));
      return;
    }

    api
      .get<{ user: User; orgs: Org[] }>('/auth/me')
      .then(({ user, orgs }) => {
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
      })
      .catch(() => {
        api.setTokens(null);
        setState({
          user: null,
          orgs: [],
          currentOrg: null,
          isAuthenticated: false,
          isLoading: false,
        });
      });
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
    <AuthContext.Provider value={{ ...state, login, verifyMfa, loginWithTokens, register, logout, switchOrg }}>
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
