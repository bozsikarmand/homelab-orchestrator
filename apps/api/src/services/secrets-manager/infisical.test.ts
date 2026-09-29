import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.INFISICAL_TOKEN = 'infisical-token';
  process.env.INFISICAL_PROJECT_ID = 'proj-1';
  process.env.INFISICAL_ENVIRONMENT = 'prod';
});

const configStore = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../config.js', () => ({
  getConfigService: () => ({
    getConfig: async (key: string) => configStore.get(key) ?? null,
    setConfig: async (key: string, value: unknown) => {
      configStore.set(key, value);
    },
    deleteConfig: async (key: string) => {
      configStore.delete(key);
    },
  }),
  encryptAsync: vi.fn(),
  decryptAsync: vi.fn(),
  ConfigService: class {},
}));

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock }));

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
    configStore.clear();
    execFileMock.mockImplementation(
      (
        _c: string,
        _a: string[],
        oOrCb: unknown,
        maybeCb?: (e: Error | null, v?: unknown) => void
      ) => {
        const cb = (typeof oOrCb === 'function' ? oOrCb : maybeCb) as (
          e: Error | null,
          v?: unknown
        ) => void;
        cb(null, { stdout: '', stderr: '' });
      }
    );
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

describe('agent credential lifecycle', () => {
  beforeEach(() => {
    fetchMock.mockReset(); // drop persistent impls from the earlier describes
    vi.stubGlobal('fetch', fetchMock);
  });

  const installParams: any = {
    serviceId: 'svc-1',
    serviceSlug: 'apex',
    vmRole: 'db',
    vmIp: '10.0.0.5',
    sshArgs: ['-i', '/key'],
    templates: [{ name: 'env', field: 'ENV', destination: '/etc/app.env' }],
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), progress: vi.fn() },
  };

  function json(body: unknown): any {
    return { ok: true, status: 200, json: async () => body, text: async () => '' };
  }

  afterEach(() => {
    delete process.env.INFISICAL_AGENT_CLIENT_ID;
    delete process.env.INFISICAL_AGENT_CLIENT_SECRET;
  });

  it('prepareAgentCredentials short-circuits with env credentials', async () => {
    process.env.INFISICAL_AGENT_CLIENT_ID = 'env-client';
    process.env.INFISICAL_AGENT_CLIENT_SECRET = 'env-secret';

    const creds = await new InfisicalSecretsManager().prepareAgentCredentials({
      serviceId: 'svc-1',
      vmRole: 'db',
      vmIp: '10.0.0.5',
    });

    expect(creds).toEqual({
      clientId: 'env-client',
      clientSecret: 'env-secret',
      infisicalAddr: 'https://app.infisical.com',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates a machine identity and client secret, persisting the identity id', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ project: { organizationId: 'org-9' } }))
      .mockResolvedValueOnce(json({ identity: { id: 'ident-1' } }))
      .mockResolvedValueOnce(json({})) // project membership
      .mockResolvedValueOnce(json({ clientSecret: 'cs-1' }));

    const creds = await new InfisicalSecretsManager().prepareAgentCredentials({
      serviceId: 'svc-1',
      vmRole: 'db',
      vmIp: '10.0.0.5',
    });

    expect(creds).toEqual(expect.objectContaining({ clientId: 'ident-1', clientSecret: 'cs-1' }));
    const [identUrl, identOpts] = fetchMock.mock.calls[1];
    expect(identUrl).toBe('https://app.infisical.com/api/v1/identities');
    expect(identOpts.method).toBe('POST');
    expect(JSON.parse(identOpts.body)).toEqual(
      expect.objectContaining({ name: 'homelab-agent-svc-1-db', organizationId: 'org-9' })
    );
    // identity persisted for later cleanup
    expect(configStore.get('secrets.infisical.agents.svc-1')).toEqual(
      expect.objectContaining({ db: 'ident-1' })
    );
  });

  it('surfaces identity/secret creation failures', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ project: { organizationId: 'org-9' } }))
      .mockResolvedValueOnce(json({})); // no identity id
    await expect(
      new InfisicalSecretsManager().prepareAgentCredentials({
        serviceId: 'svc-1',
        vmRole: 'db',
        vmIp: '10.0.0.5',
      })
    ).rejects.toThrow(/Failed to create Infisical machine identity/);

    fetchMock
      .mockResolvedValueOnce(json({ project: { organizationId: 'org-9' } }))
      .mockResolvedValueOnce(json({ identity: { id: 'ident-1' } }))
      .mockResolvedValueOnce(json({})) // project membership
      .mockResolvedValueOnce(json({})); // no secret
    await expect(
      new InfisicalSecretsManager().prepareAgentCredentials({
        serviceId: 'svc-1',
        vmRole: 'db',
        vmIp: '10.0.0.5',
      })
    ).rejects.toThrow(/Failed to create Infisical universal auth client secret/);
  });

  it('installAgent installs the CLI and pushes agent config over SSH', async () => {
    process.env.INFISICAL_AGENT_CLIENT_ID = 'env-client';
    process.env.INFISICAL_AGENT_CLIENT_SECRET = 'env-secret';

    await new InfisicalSecretsManager().installAgent(installParams);

    const commands = execFileMock.mock.calls.map((c) => [c[0], c[1]]);
    expect(commands[0][0]).toBe('ssh');
    // checksum-verified release install (2026-09-28 audit fix), not curl|bash
    const remoteCmd = commands[0][1][commands[0][1].length - 1] as string;
    expect(remoteCmd).toContain('Infisical/cli/releases/download');
    expect(remoteCmd).toContain('sha256sum -c');
    expect(remoteCmd).not.toContain('| bash');
    expect(commands[0][1]).toContain('deploy@10.0.0.5');
    // config push + agent start follow
    expect(commands.length).toBeGreaterThanOrEqual(3);
    expect(installParams.logger.info).toHaveBeenCalledWith(
      expect.stringContaining('Infisical Agent installed on db VM')
    );
  });

  it('cleanupAgent deletes each recorded identity and the config key', async () => {
    configStore.set('secrets.infisical.agents.svc-1', { db: 'ident-1', web: 'ident-2' });
    fetchMock.mockResolvedValue(json({}));

    await new InfisicalSecretsManager().cleanupAgent('svc-1');

    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'https://app.infisical.com/api/v1/identities/ident-1',
      'https://app.infisical.com/api/v1/identities/ident-2',
    ]);
    expect(fetchMock.mock.calls.every((c) => c[1]?.method === 'DELETE')).toBe(true);
    expect(configStore.has('secrets.infisical.agents.svc-1')).toBe(false);
  });

  it('cleanupAgent without config no-ops', async () => {
    await new InfisicalSecretsManager().cleanupAgent('svc-unknown');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
