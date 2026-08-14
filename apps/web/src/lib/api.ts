const API_BASE = '/api';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class ApiClient {
  private refreshPromise: Promise<void> | null = null;
  private currentOrgId: string | null = null;
  private authenticated = false;

  constructor() {
    this.currentOrgId = null;
  }

  // ---------------------------------------------------------------------------
  // Auth state (no tokens stored — httpOnly cookies handle auth)
  // ---------------------------------------------------------------------------

  setAuthenticated(value: boolean) {
    this.authenticated = value;
  }

  isAuthenticated() {
    return this.authenticated;
  }

  setCurrentOrg(orgId: string | null) {
    this.currentOrgId = orgId;
  }

  getCurrentOrgId() {
    return this.currentOrgId;
  }

  // ---------------------------------------------------------------------------
  // HTTP methods
  // ---------------------------------------------------------------------------

  async request<T>(endpoint: string, options: RequestInit = {}, retryCount = 0): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };

    // Preserve body string so retries (401 refresh / transient failures) can re-send it.
    const bodyString = options.body ? String(options.body) : undefined;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30_000);

    let response: Response;
    try {
      response = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers,
        body: bodyString,
        credentials: 'include',
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timeoutId);
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      // Retry transient network errors / timeouts for idempotent methods only.
      if (
        isTimeout &&
        retryCount < 2 &&
        (!options.method ||
          options.method === 'GET' ||
          options.method === 'DELETE' ||
          options.method === 'HEAD')
      ) {
        await delay(300 * (retryCount + 1));
        return this.request<T>(endpoint, options, retryCount + 1);
      }
      throw new ApiError(0, isTimeout ? 'Request timed out' : 'Network error', 'NETWORK_ERROR');
    } finally {
      clearTimeout(timeoutId);
    }

    // Auto-refresh on 401 (skip for auth endpoints to avoid loops)
    if (response.status === 401 && !endpoint.startsWith('/auth/')) {
      const refreshed = await this.doRefresh();
      if (!refreshed) {
        throw new ApiError(401, 'Authentication required', 'UNAUTHORIZED');
      }
      const retry = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers,
        body: bodyString,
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
  // Token refresh (cookie-based, no tokens in JS)
  // ---------------------------------------------------------------------------

  private async doRefresh(): Promise<boolean> {
    if (this.refreshPromise) {
      await this.refreshPromise;
      return this.authenticated;
    }

    let success = false;
    this.refreshPromise = (async () => {
      try {
        const res = await fetch(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
          credentials: 'include',
        });

        if (res.ok) {
          this.authenticated = true;
          success = true;
        } else {
          this.authenticated = false;
          if (
            !window.location.pathname.startsWith('/login') &&
            !window.location.pathname.startsWith('/setup')
          ) {
            window.location.href = '/login';
          }
        }
      } catch {
        this.authenticated = false;
      } finally {
        this.refreshPromise = null;
      }
    })();

    await this.refreshPromise;
    return success;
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
    public code?: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const api = new ApiClient();
