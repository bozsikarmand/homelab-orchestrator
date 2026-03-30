const API_BASE = '/api';

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

class ApiClient {
  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private refreshPromise: Promise<void> | null = null;
  private currentOrgId: string | null = null;

  constructor() {
    // Restore from localStorage for backward compatibility
    // (cookies handle auth, but in-memory token used for WebSocket query params)
    this.accessToken = localStorage.getItem('accessToken');
    this.refreshToken = localStorage.getItem('refreshToken');
    this.currentOrgId = localStorage.getItem('currentOrgId');
  }

  // ---------------------------------------------------------------------------
  // Token management
  // ---------------------------------------------------------------------------

  setTokens(tokens: Tokens | null) {
    if (tokens) {
      this.accessToken = tokens.accessToken;
      this.refreshToken = tokens.refreshToken;
      localStorage.setItem('accessToken', tokens.accessToken);
      localStorage.setItem('refreshToken', tokens.refreshToken);
    } else {
      this.accessToken = null;
      this.refreshToken = null;
      localStorage.removeItem('accessToken');
      localStorage.removeItem('refreshToken');
    }
  }

  getAccessToken() {
    return this.accessToken;
  }

  getRefreshToken() {
    return this.refreshToken;
  }

  setCurrentOrg(orgId: string | null) {
    this.currentOrgId = orgId;
    if (orgId) {
      localStorage.setItem('currentOrgId', orgId);
    } else {
      localStorage.removeItem('currentOrgId');
    }
  }

  getCurrentOrgId() {
    return this.currentOrgId;
  }

  // ---------------------------------------------------------------------------
  // HTTP methods
  // ---------------------------------------------------------------------------

  async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };

    const response = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      headers,
      credentials: 'include', // Send httpOnly cookies
    });

    // Auto-refresh on 401
    if (response.status === 401) {
      await this.doRefresh();
      // Retry — cookies are updated by refresh endpoint
      const retry = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers,
        credentials: 'include',
      });
      if (!retry.ok) {
        const body = await retry.json().catch(() => ({}));
        throw new ApiError(retry.status, parseErrorMessage(body), parseErrorCode(body));
      }
      return retry.json();
    }

    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new ApiError(response.status, parseErrorMessage(body), parseErrorCode(body));
    }

    return response.json();
  }

  get<T>(endpoint: string): Promise<T> {
    return this.request<T>(endpoint);
  }

  post<T>(endpoint: string, data?: unknown): Promise<T> {
    return this.request<T>(endpoint, {
      method: 'POST',
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  put<T>(endpoint: string, data?: unknown): Promise<T> {
    return this.request<T>(endpoint, {
      method: 'PUT',
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  patch<T>(endpoint: string, data?: unknown): Promise<T> {
    return this.request<T>(endpoint, {
      method: 'PATCH',
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  del<T>(endpoint: string): Promise<T> {
    return this.request<T>(endpoint, { method: 'DELETE' });
  }

  delete<T>(endpoint: string): Promise<T> {
    return this.del<T>(endpoint);
  }

  // ---------------------------------------------------------------------------
  // Token refresh
  // ---------------------------------------------------------------------------

  private async doRefresh(): Promise<void> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      try {
        // Refresh uses httpOnly cookie — no body needed
        const res = await fetch(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
          credentials: 'include',
        });

        if (!res.ok) {
          this.setTokens(null);
          window.location.href = '/login';
          return;
        }

        const data = await res.json();
        // Update in-memory token (used for WebSocket auth query param)
        if (data.accessToken) {
          this.setTokens({
            accessToken: data.accessToken,
            refreshToken: data.refreshToken,
          });
        }
      } catch {
        this.setTokens(null);
        window.location.href = '/login';
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }
}

function parseErrorMessage(body: any): string {
  if (typeof body.error === 'string') return body.error;
  if (body.error?.message) return body.error.message;
  if (body.message) return body.message;
  return 'Request failed';
}

function parseErrorCode(body: any): string | undefined {
  return body.error?.code || body.code;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const api = new ApiClient();
