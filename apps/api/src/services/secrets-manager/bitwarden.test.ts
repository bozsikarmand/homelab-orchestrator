import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BitwardenSecretsManager } from './bitwarden.js';

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  } as Response;
}

function manager() {
  return new BitwardenSecretsManager();
}

describe('BitwardenSecretsManager', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    process.env.BWS_ACCESS_TOKEN = 'test-token';
    process.env.BWS_ORGANIZATION_ID = 'org-1';
    process.env.BWS_PROJECT_ID = 'proj-1';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.BWS_ACCESS_TOKEN;
    delete process.env.BWS_ORGANIZATION_ID;
    delete process.env.BWS_PROJECT_ID;
  });

  it('requires an access token at construction', () => {
    delete process.env.BWS_ACCESS_TOKEN;
    expect(() => new BitwardenSecretsManager()).toThrow(/BWS_ACCESS_TOKEN/);
  });

  it('advertises no advanced capabilities', () => {
    const m = manager();
    expect(m.backend).toBe('bitwarden');
    expect(m.capabilities).toEqual({
      databaseEngine: false,
      agentTemplates: false,
      transitEncryption: false,
      tokenRotation: false,
    });
  });

  describe('healthCheck', () => {
    it('is healthy when the secrets list responds', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { data: [] }));
      expect(await manager().healthCheck()).toEqual({ healthy: true });
    });

    it('is unhealthy when the request fails', async () => {
      fetchMock.mockRejectedValue(new Error('network down'));
      expect(await manager().healthCheck()).toEqual({ healthy: false });
    });

    it('is unhealthy on non-404 HTTP errors', async () => {
      fetchMock.mockResolvedValue(jsonResponse(500, 'boom'));
      expect(await manager().healthCheck()).toEqual({ healthy: false });
    });
  });

  describe('readServiceSecrets', () => {
    it('returns the secrets under the service prefix as a flat record', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(200, {
          data: [
            { id: '1', key: 'services/openbao/svc-1/admin_password', value: 'pw' },
            { id: '2', key: 'services/openbao/svc-1/init_token', value: 'tok' },
            { id: '3', key: 'services/other/svc-9/x', value: 'nope' },
          ],
        })
      );
      const secrets = await manager().readServiceSecrets('openbao', 'svc-1');
      expect(secrets).toEqual({ admin_password: 'pw', init_token: 'tok' });
      const url = fetchMock.mock.calls[0][0] as string;
      expect(url).toContain('organizationId=org-1');
      expect(url).toContain('projectId=proj-1');
      expect(url).toContain('search=services%2Fopenbao%2Fsvc-1%2F');
    });

    it('returns null when nothing matches', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { data: [] }));
      expect(await manager().readServiceSecrets('openbao', 'svc-1')).toBeNull();
    });

    it('sends the bearer token', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { data: [] }));
      await manager().readServiceSecrets('openbao', 'svc-1');
      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-token');
    });

    it('wraps transport errors', async () => {
      fetchMock.mockRejectedValue(new Error('dns fail'));
      await expect(manager().readServiceSecrets('openbao', 'svc-1')).rejects.toThrow(
        /Bitwarden request failed/
      );
    });
  });

  describe('writeServiceSecrets', () => {
    it('creates secrets that do not exist yet', async () => {
      fetchMock.mockImplementation((url: string) => {
        if (String(url).includes('?')) return Promise.resolve(jsonResponse(200, { data: [] }));
        return Promise.resolve(jsonResponse(200, {}));
      });
      await manager().writeServiceSecrets('openbao', 'svc-1', { admin_password: 'pw' });
      const [, init] = fetchMock.mock.calls[1];
      expect(init.method).toBe('POST');
      expect(String(init.body)).toContain('services/openbao/svc-1/admin_password');
    });

    it('updates existing secrets instead of duplicating', async () => {
      fetchMock.mockImplementation((url: string) => {
        if (String(url).includes('?')) {
          return Promise.resolve(
            jsonResponse(200, {
              data: [{ id: 's-9', key: 'services/openbao/svc-1/admin_password' }],
            })
          );
        }
        return Promise.resolve(jsonResponse(200, {}));
      });
      await manager().writeServiceSecrets('openbao', 'svc-1', { admin_password: 'pw' });
      const [url, init] = fetchMock.mock.calls[1];
      expect(String(url)).toContain('/api/v1/secrets/s-9');
      expect(init.method).toBe('PUT');
    });
  });

  describe('deleteServiceSecrets', () => {
    it('deletes every secret under the service prefix', async () => {
      fetchMock.mockImplementation((url: string) => {
        if (String(url).includes('?')) {
          return Promise.resolve(
            jsonResponse(200, {
              data: [
                { id: 's-1', key: 'services/openbao/svc-1/a' },
                { id: 's-2', key: 'services/openbao/svc-1/b' },
                { id: 's-3', key: 'services/openbao/svc-1-sub/x' }, // not this service
              ],
            })
          );
        }
        return Promise.resolve(jsonResponse(200, {}));
      });
      await manager().deleteServiceSecrets('openbao', 'svc-1');
      const deletes = fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE');
      expect(deletes).toHaveLength(2);
      expect(String(deletes[0][0])).toContain('/api/v1/secrets/s-1');
      expect(String(deletes[1][0])).toContain('/api/v1/secrets/s-2');
    });

    it('does nothing when there is nothing to delete', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { data: [] }));
      await manager().deleteServiceSecrets('openbao', 'svc-1');
      expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toHaveLength(0);
    });
  });
});
