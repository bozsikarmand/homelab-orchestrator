import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getSecretsManager } from './secrets-manager.js';

// Mock fetch for Bitwarden/Infisical HTTP tests
global.fetch = vi.fn();

vi.mock('./openbao.js', () => ({
  getOpenBaoClient: vi.fn().mockResolvedValue({
    backend: 'openbao',
    healthCheck: vi.fn().mockResolvedValue({ healthy: true, version: '2.5.1' }),
    readServiceSecrets: vi.fn(),
    writeServiceSecrets: vi.fn(),
    deleteServiceSecrets: vi.fn(),
    createVmAppRole: vi.fn().mockResolvedValue({ roleId: 'r', secretId: 's' }),
    deleteVmAppRole: vi.fn(),
  }),
}));

vi.mock('./config.js', () => ({
  getConfigService: vi.fn().mockReturnValue({
    getConfig: vi.fn().mockResolvedValue(null),
    setConfig: vi.fn().mockResolvedValue(undefined),
    deleteConfig: vi.fn().mockResolvedValue(undefined),
  }),
  encrypt: vi.fn().mockReturnValue('encrypted'),
}));

describe('getSecretsManager factory', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('defaults to openbao when SECRETS_BACKEND is unset', async () => {
    delete process.env.SECRETS_BACKEND;
    const mgr = await getSecretsManager();
    expect(mgr).not.toBeNull();
    expect(mgr!.backend).toBe('openbao');
    expect(mgr!.capabilities).toEqual({
      databaseEngine: true,
      agentTemplates: true,
      transitEncryption: true,
      tokenRotation: true,
    });
  });

  it('returns infisical when configured', async () => {
    process.env.SECRETS_BACKEND = 'infisical';
    process.env.INFISICAL_TOKEN = 'token';
    process.env.INFISICAL_PROJECT_ID = 'project';
    const mgr = await getSecretsManager();
    expect(mgr).not.toBeNull();
    expect(mgr!.backend).toBe('infisical');
    expect(mgr!.capabilities).toEqual({
      databaseEngine: true,
      agentTemplates: true,
      transitEncryption: false,
      tokenRotation: false,
    });
  });

  it('returns bitwarden when configured', async () => {
    process.env.SECRETS_BACKEND = 'bitwarden';
    process.env.BWS_ACCESS_TOKEN = 'token';
    const mgr = await getSecretsManager();
    expect(mgr).not.toBeNull();
    expect(mgr!.backend).toBe('bitwarden');
    expect(mgr!.capabilities).toEqual({
      databaseEngine: false,
      agentTemplates: false,
      transitEncryption: false,
      tokenRotation: false,
    });
  });
});

describe('BitwardenSecretsManager', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      SECRETS_BACKEND: 'bitwarden',
      BWS_ACCESS_TOKEN: 'bws-token',
      BWS_PROJECT_ID: 'project',
      BWS_ORGANIZATION_ID: 'org',
    };
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('stores service secrets as per-field keys', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [] }),
    } as Response);

    const mgr = await getSecretsManager();
    await mgr!.writeServiceSecrets('gitlab-ce', 'svc-1', {
      admin_password: 'p1',
      db_password: 'p2',
    });

    const calls = vi.mocked(fetch).mock.calls;
    const postCall = calls.find((c) => c[1]?.method === 'POST');
    expect(postCall).toBeDefined();
    const body = JSON.parse(postCall![1]!.body as string);
    expect(body.key).toBe('services/gitlab-ce/svc-1/admin_password');
    expect(body.value).toBe('p1');
  });

  it('reads service secrets by prefix', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          { id: '1', key: 'services/gitlab-ce/svc-1/admin_password', value: 'p1' },
          { id: '2', key: 'services/gitlab-ce/svc-1/db_password', value: 'p2' },
        ],
      }),
    } as Response);

    const mgr = await getSecretsManager();
    const secrets = await mgr!.readServiceSecrets('gitlab-ce', 'svc-1');
    expect(secrets).toEqual({ admin_password: 'p1', db_password: 'p2' });
  });

  it('deletes service secrets by prefix', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ id: '1', key: 'services/gitlab-ce/svc-1/admin_password', value: 'p1' }],
      }),
    } as Response);

    const mgr = await getSecretsManager();
    await mgr!.deleteServiceSecrets('gitlab-ce', 'svc-1');

    const deleteCall = vi.mocked(fetch).mock.calls.find((c) => c[1]?.method === 'DELETE');
    expect(deleteCall).toBeDefined();
    expect(deleteCall![0]).toContain('/api/v1/secrets/1');
  });
});
