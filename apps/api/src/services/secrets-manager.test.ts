import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.mock('./openbao-factory.js', () => ({
  getOpenBaoClient: vi.fn(),
}));

vi.mock('./openbao-database.js', () => ({
  getOpenBaoDatabaseService: vi.fn(),
}));

vi.mock('../repositories/service.js', () => ({
  serviceRepository: {
    findFirst: vi.fn(),
  },
}));

import { getOpenBaoClient } from './openbao-factory.js';
import { getOpenBaoDatabaseService } from './openbao-database.js';
import { serviceRepository } from '../repositories/service.js';
import { getSecretsManager } from './secrets-manager.js';

const getOpenBaoClientMock = getOpenBaoClient as unknown as ReturnType<typeof vi.fn>;

const ENV_KEYS = [
  'SECRETS_BACKEND',
  'INFISICAL_TOKEN',
  'INFISICAL_PROJECT_ID',
  'INFISICAL_API_URL',
  'BWS_ACCESS_TOKEN',
] as const;

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  vi.clearAllMocks();
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

function mockFetchOnce(status: number, body: unknown) {
  const response = {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
    text: vi.fn().mockResolvedValue(JSON.stringify(body)),
  } as unknown as Response;
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
}

describe('getSecretsManager factory', () => {
  it('returns null for the openbao backend when no client is available', async () => {
    process.env.SECRETS_BACKEND = 'openbao';
    getOpenBaoClientMock.mockResolvedValue(null);
    await expect(getSecretsManager()).resolves.toBeNull();
  });

  it('creates an OpenBao manager with the full capability set', async () => {
    process.env.SECRETS_BACKEND = 'openbao';
    const client = { healthCheck: vi.fn() };
    getOpenBaoClientMock.mockResolvedValue(client);
    const mgr = await getSecretsManager();
    expect(mgr?.backend).toBe('openbao');
    expect(mgr?.capabilities).toEqual(
      expect.objectContaining({ databaseEngine: true, agentTemplates: true })
    );
  });

  it('falls back to OpenBao for unknown backend names', async () => {
    process.env.SECRETS_BACKEND = 'something-else';
    const client = { healthCheck: vi.fn() };
    getOpenBaoClientMock.mockResolvedValue(client);
    const mgr = await getSecretsManager();
    expect(mgr?.backend).toBe('openbao');
  });

  it('rejects an Infisical manager without the required env', async () => {
    process.env.SECRETS_BACKEND = 'infisical';
    delete process.env.INFISICAL_TOKEN;
    await expect(getSecretsManager()).rejects.toThrow('INFISICAL_TOKEN');
  });

  it('creates an Infisical manager when the env is complete', async () => {
    process.env.SECRETS_BACKEND = 'infisical';
    process.env.INFISICAL_TOKEN = 'tok';
    process.env.INFISICAL_PROJECT_ID = 'proj';
    const mgr = await getSecretsManager();
    expect(mgr?.backend).toBe('infisical');
  });

  it('rejects a Bitwarden manager without the access token', async () => {
    process.env.SECRETS_BACKEND = 'bitwarden';
    delete process.env.BWS_ACCESS_TOKEN;
    await expect(getSecretsManager()).rejects.toThrow('BWS_ACCESS_TOKEN');
  });
});

describe('OpenBaoSecretsManager', () => {
  const client = {
    healthCheck: vi.fn(),
    createVmAppRole: vi.fn(),
    deleteVmAppRole: vi.fn(),
  };

  async function openbaoManager() {
    process.env.SECRETS_BACKEND = 'openbao';
    getOpenBaoClientMock.mockResolvedValue(client);
    const mgr = await getSecretsManager();
    if (!mgr) throw new Error('expected manager');
    return mgr;
  }

  beforeEach(() => {
    client.healthCheck.mockResolvedValue({ healthy: true });
    client.createVmAppRole.mockReset();
    client.deleteVmAppRole.mockReset().mockResolvedValue(undefined);
    (serviceRepository.findFirst as unknown as ReturnType<typeof vi.fn>).mockReset();
    (getOpenBaoDatabaseService as unknown as ReturnType<typeof vi.fn>).mockReset();
  });

  it('prepareAgentCredentials throws when OpenBao is unhealthy', async () => {
    const mgr = await openbaoManager();
    client.healthCheck.mockResolvedValue({ healthy: false });
    await expect(
      mgr.prepareAgentCredentials({ serviceId: 's1', vmRole: 'db', vmIp: '10.0.0.1' })
    ).rejects.toThrow('not healthy');
  });

  it('prepareAgentCredentials returns null when no OpenBao service runs', async () => {
    const mgr = await openbaoManager();
    (serviceRepository.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(
      mgr.prepareAgentCredentials({ serviceId: 's1', vmRole: 'db', vmIp: '10.0.0.1' })
    ).resolves.toBeNull();
  });

  it('prepareAgentCredentials derives the address from outputs or ipAddress', async () => {
    const mgr = await openbaoManager();
    client.createVmAppRole.mockResolvedValue({ roleId: 'r', secretId: 's' });
    (serviceRepository.findFirst as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ outputs: { api_addr: 'https://bao:8200' }, ipAddress: null })
      .mockResolvedValueOnce({ outputs: {}, ipAddress: '192.168.100.101' });

    const first = await mgr.prepareAgentCredentials({
      serviceId: 's1',
      vmRole: 'db',
      vmIp: '10.0.0.1',
    });
    expect(first).toEqual({ roleId: 'r', secretId: 's', openbaoAddr: 'https://bao:8200' });
    expect(client.createVmAppRole).toHaveBeenCalledWith({
      serviceId: 's1',
      vmRole: 'db',
      vmIp: '10.0.0.1',
    });

    const second = await mgr.prepareAgentCredentials({
      serviceId: 's1',
      vmRole: 'web',
      vmIp: '10.0.0.2',
    });
    expect(second?.openbaoAddr).toBe('https://192.168.100.101:8200');
  });

  it('prepareAgentCredentials returns null when no address can be resolved', async () => {
    const mgr = await openbaoManager();
    (serviceRepository.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      outputs: {},
      ipAddress: null,
    });
    await expect(
      mgr.prepareAgentCredentials({ serviceId: 's1', vmRole: 'app', vmIp: '10.0.0.1' })
    ).resolves.toBeNull();
    expect(client.createVmAppRole).not.toHaveBeenCalled();
  });

  it('cleanupAgent deletes the AppRoles of all four VM roles', async () => {
    const mgr = await openbaoManager();
    await mgr.cleanupAgent('s1');
    expect(client.deleteVmAppRole).toHaveBeenCalledTimes(4);
    for (const role of ['db', 'web', 'proxy', 'app']) {
      expect(client.deleteVmAppRole).toHaveBeenCalledWith('s1', role);
    }
  });

  it('registerDatabase dispatches to the Oracle or Postgres registration', async () => {
    const mgr = await openbaoManager();
    const registerOracleDb = vi.fn().mockResolvedValue(undefined);
    const registerPostgresDb = vi.fn().mockResolvedValue(undefined);
    (getOpenBaoDatabaseService as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      registerOracleDb,
      registerPostgresDb,
    });

    await mgr.registerDatabase({
      serviceId: 's1',
      dbType: 'oracle',
      host: '10.0.0.1',
      port: 1521,
      serviceName: 'FREEPDB1',
      adminUsername: 'SYS',
      adminPassword: 'pw',
    });
    expect(registerOracleDb).toHaveBeenCalledWith(
      expect.objectContaining({ serviceId: 's1', host: '10.0.0.1', sysPassword: 'pw' })
    );

    await mgr.registerDatabase({
      serviceId: 's2',
      dbType: 'postgres',
      host: '10.0.0.2',
      port: 5432,
      adminUsername: 'pg',
      adminPassword: 'pw2',
    });
    expect(registerPostgresDb).toHaveBeenCalledWith(
      expect.objectContaining({ serviceId: 's2', host: '10.0.0.2', database: 'postgres' })
    );
  });

  it('registerDatabase throws when the Database Engine is unavailable', async () => {
    const mgr = await openbaoManager();
    (getOpenBaoDatabaseService as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(
      mgr.registerDatabase({
        serviceId: 's1',
        dbType: 'oracle',
        host: '10.0.0.1',
        port: 1521,
        adminUsername: 'SYS',
        adminPassword: 'pw',
      })
    ).rejects.toThrow('not available');
  });

  it('getDatabaseCredential returns null on a missing engine or lookup failure', async () => {
    const mgr = await openbaoManager();
    (getOpenBaoDatabaseService as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(mgr.getDatabaseCredential('s1', 'ro')).resolves.toBeNull();

    (getOpenBaoDatabaseService as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      getCredentials: vi.fn().mockRejectedValue(new Error('lease revoked')),
    });
    await expect(mgr.getDatabaseCredential('s1', 'ro')).resolves.toBeNull();
  });
});

describe('InfisicalSecretsManager', () => {
  async function infisicalManager() {
    process.env.SECRETS_BACKEND = 'infisical';
    process.env.INFISICAL_TOKEN = 'tok';
    process.env.INFISICAL_PROJECT_ID = 'proj';
    process.env.INFISICAL_ENVIRONMENT = 'prod';
    const mgr = await getSecretsManager();
    if (!mgr) throw new Error('expected manager');
    return mgr;
  }

  it('maps listed secrets into a key/value record', async () => {
    const mgr = await infisicalManager();
    mockFetchOnce(200, {
      secrets: [
        { secretKey: 'oracle_sys_password', secretValue: 'pw' },
        { secretKey: 'apex_admin_password', secretValue: 'pw2' },
      ],
    });

    const secrets = await mgr.readServiceSecrets('apex', 'svc-1');
    expect(secrets).toEqual({ oracle_sys_password: 'pw', apex_admin_password: 'pw2' });
  });

  it('returns null for an empty folder and treats 404 as missing', async () => {
    const mgr = await infisicalManager();
    mockFetchOnce(200, { secrets: [] });
    await expect(mgr.readServiceSecrets('apex', 'svc-1')).resolves.toBeNull();

    mockFetchOnce(404, {});
    await expect(mgr.readServiceSecrets('apex', 'svc-1')).resolves.toBeNull();
  });

  it('healthCheck reports unhealthy on HTTP errors', async () => {
    const mgr = await infisicalManager();
    mockFetchOnce(500, { error: 'boom' });
    await expect(mgr.healthCheck()).resolves.toEqual({ healthy: false });
  });

  it('writeServiceSecrets POSTs new secrets and PATCHes existing ones', async () => {
    const mgr = await infisicalManager();
    const calls: Array<{ url: string; method?: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), method: init.method });
        // Call sequence: lookup a (1) → POST a (2) → lookup b (3) → PATCH b (4).
        // The second lookup sees calls.length === 3.
        const found = calls.length === 3;
        return {
          ok: true,
          status: 200,
          json: async () => (found ? { secret: { secretKey: 'b' } } : {}),
          text: async () => '{}',
        } as unknown as Response;
      })
    );

    await mgr.writeServiceSecrets('apex', 'svc-1', { a: '1', b: '2' });

    const methods = calls.map((c) => c.method ?? 'GET');
    expect(methods).toEqual(['GET', 'POST', 'GET', 'PATCH']);
    // The lookup carries the folder in the query string; the POST/PATCH body
    // carries it as JSON.
    expect(calls[0].url).toContain('secretPath=%2Fservices%2Fapex%2Fsvc-1');
    expect(calls[1].url).toContain('/api/v3/secrets/raw');
  });

  it('deleteServiceSecrets deletes each listed key and skips empty folders', async () => {
    const mgr = await infisicalManager();
    let deleteCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
        if (init.method === 'DELETE') deleteCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () =>
            init.method === 'DELETE' ? {} : { secrets: [{ secretKey: 'a' }, { secretKey: 'b' }] },
          text: async () => '{}',
        } as unknown as Response;
      })
    );

    await mgr.deleteServiceSecrets('apex', 'svc-1');
    expect(deleteCount).toBe(2);

    deleteCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ secrets: [] }),
        text: async () => '{}',
      } as unknown as Response)
    );
    await mgr.deleteServiceSecrets('apex', 'svc-2');
    expect(deleteCount).toBe(0);
  });
});
