import { useState, useEffect, useCallback } from 'react';
import { api } from '../lib/api';

interface User {
  id: string;
  email: string;
  role: 'ADMIN' | 'USER';
}

interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
}

export function useAuth() {
  const [state, setState] = useState<AuthState>({
    user: null,
    isAuthenticated: false,
    isLoading: true,
  });

  useEffect(() => {
    const token = api.getToken();
    if (!token) {
      setState({ user: null, isAuthenticated: false, isLoading: false });
      return;
    }

    api
      .get<{ user: User }>('/auth/me')
      .then(({ user }) => {
        setState({ user, isAuthenticated: true, isLoading: false });
      })
      .catch(() => {
        api.setToken(null);
        setState({ user: null, isAuthenticated: false, isLoading: false });
      });
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const { token, user } = await api.post<{ token: string; user: User }>(
      '/auth/login',
      { email, password }
    );
    api.setToken(token);
    setState({ user, isAuthenticated: true, isLoading: false });
  }, []);

  const register = useCallback(async (email: string, password: string) => {
    const { token, user } = await api.post<{ token: string; user: User }>(
      '/auth/register',
      { email, password }
    );
    api.setToken(token);
    setState({ user, isAuthenticated: true, isLoading: false });
  }, []);

  const logout = useCallback(() => {
    api.setToken(null);
    setState({ user: null, isAuthenticated: false, isLoading: false });
  }, []);

  return {
    ...state,
    login,
    register,
    logout,
  };
}
