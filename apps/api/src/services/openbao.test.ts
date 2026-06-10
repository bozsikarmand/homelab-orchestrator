import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockFetch = vi.fn();
vi.mock('undici', () => ({
  fetch: (...args: any[]) => mockFetch(...args),
  Agent: vi.fn(),
}));

import { OpenBaoClient, extractSecrets } from './openbao.js';

describe('extractSecrets', () => {
  it('extracts password-type variables from config', () => {
    const def = {
      variables: [
        { name: 'db_password', type: 'password' },
        { name: 'admin_user', type: 'string' },
        { name: 'api_key', type: 'password' },
      ],
    };
    const config = { db_password: 'secret123', admin_user: 'admin', api_key: 'key456' };
    const result = extractSecrets(def, config);
    expect(result).toEqual({ db_password: 'secret123', api_key: 'key456' });
  });

  it('ignores password variables with no value in config', () => {
    const def = { variables: [{ name: 'pw', type: 'password' }] };
    const result = extractSecrets(def, {});
    expect(result).toEqual({});
  });

  it('returns empty when no variables defined', () => {
    expect(extractSecrets({}, {})).toEqual({});
    expect(extractSecrets({ variables: [] }, {})).toEqual({});
  });
});

describe('OpenBaoClient', () => {
  describe('cfAccessHeaders', () => {
    it('includes CF-Access headers when configured', () => {
      const client = new OpenBaoClient({
        url: 'https://openbao.example.com',
        token: 'test-token',
        cfAccessClientId: 'client-id',
        cfAccessClientSecret: 'client-secret',
      });
      // Access private getter via any
      const headers = (client as any).cfAccessHeaders;
      expect(headers['CF-Access-Client-Id']).toBe('client-id');
      expect(headers['CF-Access-Client-Secret']).toBe('client-secret');
    });

    it('returns empty when CF credentials missing', () => {
      const client = new OpenBaoClient({ url: 'https://bao.test', token: 'tok' });
      const headers = (client as any).cfAccessHeaders;
      expect(headers).toEqual({});
    });
  });

  describe('healthCheck', () => {
    beforeEach(() => {
      vi.restoreAllMocks();
      mockFetch.mockReset();
    });

    it('returns healthy on 200', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ version: '2.5.1' }),
      });

      const client = new OpenBaoClient({ url: 'https://bao.test', token: 'tok' });
      const result = await client.healthCheck();
      expect(result.healthy).toBe(true);
      expect(result.version).toBe('2.5.1');
    });

    it('returns healthy on 429 (standby)', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 429,
      });

      const client = new OpenBaoClient({ url: 'https://bao.test', token: 'tok' });
      const result = await client.healthCheck();
      expect(result.healthy).toBe(true);
    });

    it('returns unhealthy on 500', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
      });

      const client = new OpenBaoClient({ url: 'https://bao.test', token: 'tok' });
      const result = await client.healthCheck();
      expect(result.healthy).toBe(false);
      expect(result.error).toBe('HTTP 500');
    });

    it('returns unhealthy on network error', async () => {
      mockFetch.mockRejectedValue(new Error('ECONNREFUSED'));

      const client = new OpenBaoClient({ url: 'https://bao.test', token: 'tok' });
      const result = await client.healthCheck();
      expect(result.healthy).toBe(false);
      expect(result.error).toBe('ECONNREFUSED');
    });
  });
});
