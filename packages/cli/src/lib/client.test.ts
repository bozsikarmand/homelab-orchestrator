import { describe, it, expect, vi, beforeEach } from 'vitest';

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));
vi.mock('undici', () => ({ request: requestMock }));

import { configureClient, api, getCurrentOrgId, ApiError } from './client.js';

function mockResponse(statusCode: number, body: string) {
  requestMock.mockResolvedValue({
    statusCode,
    body: { text: () => Promise.resolve(body) },
  });
}

describe('cli client', () => {
  beforeEach(() => {
    requestMock.mockReset();
  });

  it('refuses to call the API before configureClient', async () => {
    await expect(api.get('/services')).rejects.toThrow(/not configured/i);
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('strips a trailing slash from the base URL', async () => {
    configureClient('https://orch.example.com/', 'test-key');
    mockResponse(200, '{}');
    await api.get('/services');
    expect(requestMock).toHaveBeenCalledWith(
      'https://orch.example.com/services',
      expect.objectContaining({ method: 'GET' })
    );
  });

  it('sends the ApiKey authorization header', async () => {
    configureClient('https://orch.example.com', 'secret-key');
    mockResponse(200, '{"ok":true}');
    await api.get('/services');
    expect(requestMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'ApiKey secret-key' }),
      })
    );
  });

  it('serializes POST bodies and sets content type', async () => {
    configureClient('https://orch.example.com', 'k');
    mockResponse(200, '{}');
    await api.post('/services', { name: 'x' });
    const [, opts] = requestMock.mock.calls[0];
    expect(opts.method).toBe('POST');
    expect(opts.body).toBe('{"name":"x"}');
    expect(opts.headers['Content-Type']).toBe('application/json');
  });

  it('parses JSON responses', async () => {
    configureClient('https://orch.example.com', 'k');
    mockResponse(200, '{"services":[]}');
    const data = await api.get<{ services: unknown[] }>('/services');
    expect(data.services).toEqual([]);
  });

  it('returns undefined for empty responses', async () => {
    configureClient('https://orch.example.com', 'k');
    mockResponse(204, '');
    expect(await api.delete('/services/1')).toBeUndefined();
  });

  it('throws ApiError with the parsed error body on 4xx/5xx', async () => {
    configureClient('https://orch.example.com', 'k');
    mockResponse(403, '{"error":"forbidden","code":"ORG_REQUIRED"}');
    try {
      await api.get('/admin');
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      const err = e as ApiError;
      expect(err.status).toBe(403);
      expect(err.code).toBe('ORG_REQUIRED');
      expect(err.message).toBe('forbidden');
    }
  });

  it('falls back to the raw body when the error is not JSON', async () => {
    configureClient('https://orch.example.com', 'k');
    mockResponse(500, 'upstream exploded');
    try {
      await api.get('/x');
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).message).toBe('upstream exploded');
    }
  });

  it('resolves the current org and caches it', async () => {
    configureClient('https://orch.example.com', 'k');
    mockResponse(200, '{"user":{},"orgs":[],"currentOrg":{"id":"org-1"}}');
    expect(await getCurrentOrgId()).toBe('org-1');
    expect(await getCurrentOrgId()).toBe('org-1');
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it('fails when the API key has no org', async () => {
    configureClient('https://orch.example.com', 'k');
    mockResponse(200, '{"user":{},"orgs":[],"currentOrg":null}');
    await expect(getCurrentOrgId()).rejects.toThrow(/no organization/i);
  });
});
