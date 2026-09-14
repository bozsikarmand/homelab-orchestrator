import { request as httpRequest } from 'undici';

let baseUrl = '';
let apiKey = '';

export function configureClient(url: string, key: string): void {
  baseUrl = url.replace(/\/$/, '');
  apiKey = key;
  // New credentials invalidate the cached /auth/me identity.
  meCache = null;
}

function isConfigured(): boolean {
  return Boolean(baseUrl && apiKey);
}

interface ApiErrorBody {
  error?: string;
  message?: string;
  details?: unknown;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;

  constructor(status: number, body: ApiErrorBody) {
    super(body.error || body.message || `HTTP ${status}`);
    this.status = status;
    this.code = (body as unknown as Record<string, string>).code;
    this.details = body.details;
  }
}

async function fetchJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!isConfigured()) {
    throw new Error(
      'CLI not configured: set HOMELAB_API_URL and HOMELAB_API_KEY, or use --api-url and --api-key'
    );
  }

  const url = `${baseUrl}${path}`;
  const headers: Record<string, string> = {
    Authorization: `ApiKey ${apiKey}`,
    Accept: 'application/json',
  };

  let bodyText: string | undefined;
  if (body !== undefined) {
    bodyText = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }

  const res = await httpRequest(url, {
    method,
    headers,
    body: bodyText,
  });

  const text = await res.body.text();
  if (res.statusCode >= 400) {
    let parsed: ApiErrorBody = {};
    try {
      parsed = JSON.parse(text) as ApiErrorBody;
    } catch {
      parsed = { error: text || `HTTP ${res.statusCode}` };
    }
    throw new ApiError(res.statusCode, parsed);
  }

  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

export const api = {
  get: <T>(path: string) => fetchJson<T>('GET', path),
  post: <T>(path: string, body?: unknown) => fetchJson<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => fetchJson<T>('PUT', path, body),
  delete: <T>(path: string) => fetchJson<T>('DELETE', path),
};

let meCache: { user: unknown; orgs: unknown[]; currentOrg: { id: string } } | null = null;

export async function getCurrentOrgId(): Promise<string> {
  if (meCache) return meCache.currentOrg.id;
  const me = await api.get<{ user: unknown; orgs: unknown[]; currentOrg: { id: string } }>(
    '/auth/me'
  );
  if (!me.currentOrg?.id) {
    throw new Error(
      'No organization associated with this API key. Create an org or use a different key.'
    );
  }
  meCache = me;
  return me.currentOrg.id;
}
