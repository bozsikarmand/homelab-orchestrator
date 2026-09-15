import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// api.ts instantiates a module-level singleton; import it fresh per test file
// and drive it through the global fetch stub.
const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

describe('ApiClient', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function freshApi() {
    const mod = await import('./api');
    return mod.api;
  }

  it('tracks auth and org state without tokens', async () => {
    const api = await freshApi();
    expect(api.isAuthenticated()).toBe(false);
    api.setAuthenticated(true);
    expect(api.isAuthenticated()).toBe(true);

    expect(api.getCurrentOrgId()).toBeNull();
    api.setCurrentOrg('org-1');
    expect(api.getCurrentOrgId()).toBe('org-1');
    api.setCurrentOrg(null);
    expect(api.getCurrentOrgId()).toBeNull();
  });

  it('GETs JSON with credentials and content type', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { hello: 'world' }));
    const api = await freshApi();

    const result = await api.get<{ hello: string }>('/services');

    expect(result).toEqual({ hello: 'world' });
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/services');
    expect(opts.credentials).toBe('include');
    expect(opts.headers['Content-Type']).toBe('application/json');
  });

  it.each([
    ['post', { note: 'hi' }],
    ['put', { note: 'hi' }],
    ['patch', { note: 'hi' }],
  ] as const)('%s serializes the body and method', async (method, data) => {
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    const api = await freshApi();

    await api[method]('/things', data);

    const [, opts] = fetchMock.mock.calls[0];
    expect(opts.method).toBe(method.toUpperCase());
    expect(opts.body).toBe(JSON.stringify(data));
  });

  it('delete works via both aliases', async () => {
    fetchMock.mockResolvedValue(jsonResponse(204, undefined));
    const api = await freshApi();

    await api.del('/things/1');
    await api.delete('/things/2');

    expect(fetchMock.mock.calls.map((c) => c[1].method)).toEqual(['DELETE', 'DELETE']);
  });

  it('parses error shapes from the backend', async () => {
    const api = await freshApi();

    fetchMock.mockResolvedValue(jsonResponse(400, { error: 'Slug already taken' }));
    await expect(api.get('/orgs')).rejects.toMatchObject({
      status: 400,
      message: 'Slug already taken',
    });

    fetchMock.mockResolvedValue(
      jsonResponse(403, { error: { message: 'nope', code: 'FORBIDDEN' } })
    );
    await expect(api.get('/orgs')).rejects.toMatchObject({
      status: 403,
      message: 'nope',
      code: 'FORBIDDEN',
    });

    fetchMock.mockResolvedValue(jsonResponse(500, {}));
    await expect(api.get('/orgs')).rejects.toMatchObject({
      status: 500,
      message: 'Request failed',
    });
  });

  it('refreshes once on 401 and retries the original request', async () => {
    const api = await freshApi();
    api.setAuthenticated(true);

    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, {})) // original request
      .mockResolvedValueOnce(jsonResponse(200, { success: true })) // refresh
      .mockResolvedValueOnce(jsonResponse(200, { value: 42 })); // retry

    const result = await api.get<{ value: number }>('/services');

    expect(result).toEqual({ value: 42 });
    expect(fetchMock.mock.calls[1][0]).toBe('/api/auth/refresh');
    expect(fetchMock.mock.calls[1][1].method).toBe('POST');
    expect(api.isAuthenticated()).toBe(true);
  });

  it('throws UNAUTHORIZED when the refresh fails', async () => {
    // jsdom prints "Not implemented: navigation" when the client redirects;
    // that is expected here — silence the noise.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = await freshApi();
    api.setAuthenticated(true);

    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(401, {})); // refresh also fails

    await expect(api.get('/services')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(api.isAuthenticated()).toBe(false);
  });

  it('does not refresh auth endpoints (loop protection)', async () => {
    const api = await freshApi();
    fetchMock.mockResolvedValue(jsonResponse(401, {}));

    await expect(api.get('/auth/sessions')).rejects.toMatchObject({ status: 401 });
    // exactly one call — no refresh attempt for /auth/*
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent 401 refreshes into a single request', async () => {
    const api = await freshApi();

    // each endpoint 401s exactly once (forcing a refresh), then succeeds
    const seen = new Set<string>();
    let refreshCalls = 0;
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/auth/refresh') {
        refreshCalls++;
        return Promise.resolve(jsonResponse(200, {}));
      }
      if (!seen.has(String(url))) {
        seen.add(String(url));
        return Promise.resolve(jsonResponse(401, {}));
      }
      return Promise.resolve(jsonResponse(200, { ok: true }));
    });

    const [a, b] = await Promise.all([api.get('/x'), api.get('/y')]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(refreshCalls).toBe(1);
  });

  it('retries idempotent methods on timeout, then throws', async () => {
    vi.useFakeTimers();
    const api = await freshApi();

    const abortError = new Error('aborted');
    abortError.name = 'AbortError';
    fetchMock.mockRejectedValue(abortError);

    const promise = api.get('/flaky');
    // attach the rejection handler BEFORE flushing timers, otherwise the
    // rejected promise is flagged as unhandled while the retry delays run
    const assertion = expect(promise).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Request timed out',
    });
    // let the 300ms / 600ms retry delays elapse
    await vi.runAllTimersAsync();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('does not retry non-idempotent methods on timeout', async () => {
    const api = await freshApi();
    const abortError = new Error('aborted');
    abortError.name = 'AbortError';
    fetchMock.mockRejectedValue(abortError);

    await expect(api.post('/things', { a: 1 })).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
