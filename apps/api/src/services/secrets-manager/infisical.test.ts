import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.INFISICAL_TOKEN = 'infisical-token';
  process.env.INFISICAL_PROJECT_ID = 'proj-1';
  process.env.INFISICAL_ENVIRONMENT = 'prod';
});

import { InfisicalSecretsManager } from './infisical.js';

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function manager(): InfisicalSecretsManager {
  return new InfisicalSecretsManager();
}

describe('InfisicalSecretsManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requires token and project env vars', () => {
    delete process.env.INFISICAL_TOKEN;
    expect(() => new InfisicalSecretsManager()).toThrow(/INFISICAL_TOKEN/);
    process.env.INFISICAL_TOKEN = 'infisical-token';

    delete process.env.INFISICAL_PROJECT_ID;
    expect(() => new InfisicalSecretsManager()).toThrow(/INFISICAL_PROJECT_ID/);
    process.env.INFISICAL_PROJECT_ID = 'proj-1';
  });

  it('healthCheck reflects API reachability', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { secrets: [] }));
    await expect(manager().healthCheck()).resolves.toEqual({ healthy: true });

    fetchMock.mockRejectedValue(new Error('ENOTFOUND'));
    await expect(manager().healthCheck()).resolves.toEqual({ healthy: false });
  });

  it('reads service secrets into a key/value map', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        secrets: [
          { secretKey: 'db_password', secretValue: 'pw' },
          { secretKey: 'api_key', secretValue: 'key' },
        ],
      })
    );

    const secrets = await manager().readServiceSecrets('postgres', 'svc-1');

    expect(secrets).toEqual({ db_password: 'pw', api_key: 'key' });
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/v3/secrets?');
    expect(url).toContain('workspaceId=proj-1');
    expect(url).toContain('secretPath=%2Fservices%2Fpostgres%2Fsvc-1');
    expect(opts.headers.Authorization).toBe('Bearer infisical-token');
  });

  it('maps empty and missing secret sets to null', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { secrets: [] }));
    await expect(manager().readServiceSecrets('app', 'svc-1')).resolves.toBeNull();

    fetchMock.mockResolvedValue(jsonResponse(404, {}));
    await expect(manager().readServiceSecrets('app', 'svc-1')).resolves.toBeNull();
  });

  it('updates existing secrets with PATCH and creates new ones with POST', async () => {
    fetchMock
      // first key exists -> PATCH
      .mockResolvedValueOnce(jsonResponse(200, { secret: { secretKey: 'a' } }))
      .mockResolvedValueOnce(jsonResponse(200, {}))
      // second key missing -> POST
      .mockResolvedValueOnce(jsonResponse(404, null))
      .mockResolvedValueOnce(jsonResponse(200, {}));

    await manager().writeServiceSecrets('app', 'svc-1', { a: '1', b: '2' });

    const patchCall = fetchMock.mock.calls[1];
    expect(patchCall[0]).toBe('https://app.infisical.com/api/v3/secrets/raw/a');
    expect(patchCall[1].method).toBe('PATCH');
    expect(JSON.parse(patchCall[1].body)).toEqual(
      expect.objectContaining({
        secretName: 'a',
        secretValue: '1',
        secretPath: '/services/app/svc-1',
      })
    );

    const postCall = fetchMock.mock.calls[3];
    expect(postCall[0]).toBe('https://app.infisical.com/api/v3/secrets/raw');
    expect(postCall[1].method).toBe('POST');
  });

  it('deletes each existing secret and no-ops when absent', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { secrets: [] }));
    await manager().deleteServiceSecrets('app', 'svc-1');
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the read

    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { secrets: [{ secretKey: 'x', secretValue: '1' }] }))
      .mockResolvedValueOnce(jsonResponse(200, {}));

    await manager().deleteServiceSecrets('app', 'svc-1');
    const [url, opts] = fetchMock.mock.calls[1];
    expect(url).toContain('/api/v3/secrets/raw/x?');
    expect(opts.method).toBe('DELETE');
  });

  it('surfaces non-404 HTTP errors with context', async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, 'boom'));
    await expect(manager().readServiceSecrets('app', 'svc-1')).rejects.toThrow(
      /Infisical request failed/
    );
  });

  it('declares unsupported capabilities honestly', async () => {
    const m = manager();
    expect(m.capabilities).toEqual({
      databaseEngine: true,
      agentTemplates: true,
      transitEncryption: false,
      tokenRotation: false,
    });
    await expect(m.getDatabaseCredential('svc-1', 'db')).resolves.toBeNull();
    await expect(m.rotateToken()).rejects.toThrow(/not supported/);
  });
});
