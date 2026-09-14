import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../config.js', () => ({
  getConfigService: vi.fn(),
}));

import { getConfigService } from '../config.js';
import { InfisicalSecretsManager } from './infisical.js';

const getConfigServiceMock = getConfigService as unknown as ReturnType<typeof vi.fn>;
const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  } as Response;
}

describe('InfisicalSecretsManager', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(jsonResponse(200, { secrets: [] }));
    getConfigServiceMock.mockReturnValue({
      getConfig: vi.fn().mockResolvedValue(null),
      setConfig: vi.fn().mockResolvedValue(undefined),
      deleteConfig: vi.fn().mockResolvedValue(undefined),
    });
    process.env.INFISICAL_TOKEN = 'tok';
    process.env.INFISICAL_PROJECT_ID = 'proj-1';
    process.env.INFISICAL_ENVIRONMENT = 'prod';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.INFISICAL_TOKEN;
    delete process.env.INFISICAL_PROJECT_ID;
    delete process.env.INFISICAL_ENVIRONMENT;
  });

  it('requires the token and project id at construction', () => {
    delete process.env.INFISICAL_TOKEN;
    expect(() => new InfisicalSecretsManager()).toThrow(/INFISICAL_TOKEN/);
    process.env.INFISICAL_TOKEN = 'tok';
    delete process.env.INFISICAL_PROJECT_ID;
    expect(() => new InfisicalSecretsManager()).toThrow(/INFISICAL_PROJECT_ID/);
  });

  it('is healthy when the secrets list responds', async () => {
    expect(await new InfisicalSecretsManager().healthCheck()).toEqual({ healthy: true });
  });

  it('is unhealthy when the request fails', async () => {
    fetchMock.mockRejectedValue(new Error('down'));
    expect(await new InfisicalSecretsManager().healthCheck()).toEqual({ healthy: false });
  });

  describe('readServiceSecrets', () => {
    it('reduces the secret list to a flat record under the service path', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(200, {
          secrets: [
            { secretKey: 'admin_password', secretValue: 'pw' },
            { secretKey: 'init_token', secretValue: 'tok' },
          ],
        })
      );
      const secrets = await new InfisicalSecretsManager().readServiceSecrets('openbao', 'svc-1');
      expect(secrets).toEqual({ admin_password: 'pw', init_token: 'tok' });
      const url = fetchMock.mock.calls[0][0] as string;
      expect(url).toContain('workspaceId=proj-1');
      expect(url).toContain('environment=prod');
      expect(url).toContain(encodeURIComponent('/services/openbao/svc-1'));
    });

    it('returns null for an empty folder', async () => {
      expect(await new InfisicalSecretsManager().readServiceSecrets('openbao', 'svc-1')).toBeNull();
    });

    it('sends the bearer token', async () => {
      await new InfisicalSecretsManager().readServiceSecrets('openbao', 'svc-1');
      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok');
    });
  });

  describe('writeServiceSecrets', () => {
    it('creates secrets that do not exist yet', async () => {
      await new InfisicalSecretsManager().writeServiceSecrets('openbao', 'svc-1', { pw: 'v' });
      const writes = fetchMock.mock.calls.filter((c) => c[1]?.method);
      expect(writes[0][1].method).toBe('POST');
      const body = JSON.parse(writes[0][1].body);
      expect(body).toMatchObject({
        workspaceId: 'proj-1',
        environment: 'prod',
        secretPath: '/services/openbao/svc-1',
        secretName: 'pw',
        secretValue: 'v',
      });
    });

    it('patches existing secrets instead of duplicating', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { secret: { id: 's-1' } }));
      await new InfisicalSecretsManager().writeServiceSecrets('openbao', 'svc-1', { pw: 'v2' });
      const writes = fetchMock.mock.calls.filter((c) => c[1]?.method);
      expect(writes[0][1].method).toBe('PATCH');
      expect(String(writes[0][0])).not.toContain('workspaceId=');
    });
  });

  describe('deleteServiceSecrets', () => {
    it('deletes every secret in the service folder', async () => {
      fetchMock.mockImplementation((url: string, init?: { method?: string }) => {
        if (init?.method === 'DELETE') return Promise.resolve(jsonResponse(200, {}));
        return Promise.resolve(
          jsonResponse(200, { secrets: [{ secretKey: 'a' }, { secretKey: 'b' }] })
        );
      });
      await new InfisicalSecretsManager().deleteServiceSecrets('openbao', 'svc-1');
      const deletes = fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE');
      expect(deletes).toHaveLength(2);
      expect(String(deletes[0][0])).toContain('/api/v3/secrets/raw/a?');
    });

    it('does nothing for a missing folder', async () => {
      await new InfisicalSecretsManager().deleteServiceSecrets('openbao', 'svc-1');
      expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toHaveLength(0);
    });
  });

  describe('cleanupAgent', () => {
    it('deletes registered machine identities and clears the config key', async () => {
      const deleteConfig = vi.fn().mockResolvedValue(undefined);
      getConfigServiceMock.mockReturnValue({
        getConfig: vi.fn().mockResolvedValue({ db: 'id-db', web: 'id-web', app: '' }),
        deleteConfig,
      });
      await new InfisicalSecretsManager().cleanupAgent('svc-1');
      const deletes = fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE');
      expect(deletes).toHaveLength(2); // empty identity id skipped
      expect(String(deletes[0][0])).toContain('/api/v1/identities/id-db');
      expect(deleteConfig).toHaveBeenCalledWith('secrets.infisical.agents.svc-1');
    });

    it('tolerates identity deletion failures', async () => {
      const deleteConfig = vi.fn().mockResolvedValue(undefined);
      getConfigServiceMock.mockReturnValue({
        getConfig: vi.fn().mockResolvedValue({ db: 'id-db' }),
        deleteConfig,
      });
      fetchMock.mockRejectedValue(new Error('api down'));
      await new InfisicalSecretsManager().cleanupAgent('svc-1');
      expect(deleteConfig).toHaveBeenCalled();
    });
  });

  describe('registerDatabase', () => {
    it('requires the project slug', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, {})); // no project.slug
      await expect(
        new InfisicalSecretsManager().registerDatabase({
          serviceId: 'svc-1',
          dbType: 'oracle',
          host: '10.0.0.11',
          port: 1521,
          adminUsername: 'SYS',
          adminPassword: 'pw',
        })
      ).rejects.toThrow(/project slug/);
    });

    it('rejects postgres dynamic secrets for now', async () => {
      fetchMock.mockResolvedValue(jsonResponse(200, { project: { slug: 'homelab' } }));
      await expect(
        new InfisicalSecretsManager().registerDatabase({
          serviceId: 'svc-1',
          dbType: 'postgres',
          host: 'h',
          port: 5432,
          adminUsername: 'u',
          adminPassword: 'p',
        })
      ).rejects.toThrow(/PostgreSQL/);
    });

    it('creates oracle dynamic secrets for each role', async () => {
      fetchMock.mockImplementation((url: string) => {
        if (String(url).includes('/api/v1/projects/')) {
          return Promise.resolve(jsonResponse(200, { project: { slug: 'homelab' } }));
        }
        return Promise.resolve(
          jsonResponse(200, { dynamicSecret: { name: 'homelab-svc-1-admin' } })
        );
      });
      await new InfisicalSecretsManager().registerDatabase({
        serviceId: 'svc-1',
        dbType: 'oracle',
        host: '10.0.0.11',
        port: 1521,
        serviceName: 'FREEPDB1',
        adminUsername: 'SYS',
        adminPassword: 'pw',
      });
      const creates = fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST');
      expect(creates.length).toBeGreaterThanOrEqual(3); // admin/app/readonly/...
      expect(String(creates[0][0])).toContain('/api/v1/dynamic-secrets');
      const body = JSON.parse(creates[0][1].body);
      expect(JSON.stringify(body)).toContain('homelab-svc-1');
    });
  });
});
