import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const fsMock = vi.hoisted(() => ({
  access: vi.fn(),
  rm: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('fs/promises', () => ({ ...fsMock, default: fsMock }));

const runnerMock = vi.hoisted(() => ({
  destroy: vi.fn(),
  on: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock('../terraform/runner.js', () => ({
  TerraformRunner: vi.fn(function () {
    return runnerMock;
  }),
}));

const sshKeygenMock = vi.hoisted(() => ({
  generateEphemeralKeyPair: vi.fn(),
  generateEphemeralKeyPairs: vi.fn(),
  cleanupEphemeralKeyPair: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../ssh-keygen.js', () => sshKeygenMock);

const catalogMock = vi.hoisted(() => ({ getServiceDefinition: vi.fn() }));
vi.mock('../catalog.js', () => catalogMock);

const tfMock = vi.hoisted(() => ({
  buildTfEnv: vi.fn().mockReturnValue({}),
  writeProviderConfig: vi.fn().mockResolvedValue(undefined),
  cleanupProviderCredentials: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./terraform.js', () => tfMock);

vi.mock('./utils.js', () => ({
  getVmPrefixes: vi.fn().mockReturnValue([]),
  inferGateway: vi.fn(),
}));

const secretsManagerMock = vi.hoisted(() => ({
  getSecretsManager: vi.fn(),
}));
vi.mock('../secrets-manager.js', () => secretsManagerMock);

const configMock = vi.hoisted(() => ({
  getConfig: vi.fn(),
  deleteConfig: vi.fn(),
}));
vi.mock('../config.js', () => ({
  getConfigService: () => configMock,
  encryptAsync: vi.fn(),
  decryptAsync: vi.fn(),
  ConfigService: class {},
}));

const cloudflareMock = vi.hoisted(() => ({
  cleanupServiceDns: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./cloudflare.js', () => cloudflareMock);

const invalidateMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('../../middleware/auth.js', () => ({
  invalidateAuthModeCache: invalidateMock,
  authenticate: vi.fn(),
  requirePlatformAdmin: vi.fn(),
}));

import {
  cleanupAfterDestroy,
  destroyTerraformWorkspace,
  destroyVmsViaProviderApi,
} from './destroy.js';

const logger = () => ({
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  progress: vi.fn().mockResolvedValue(undefined),
  log: vi.fn().mockResolvedValue(undefined),
});

const service: any = {
  id: 'svc-1',
  catalogSlug: 'postgres',
  tfStatePath: '/ws/org/svc-1',
  vmId: 100,
  config: {},
};
const provider: any = { type: 'PROXMOX', credentials: {} };

beforeEach(() => {
  vi.clearAllMocks();
  catalogMock.getServiceDefinition.mockResolvedValue({ terraform: {} });
});

describe('destroyTerraformWorkspace', () => {
  it('skips when there is no usable workspace', async () => {
    // no state path at all -> nothing to destroy (reported as not destroyed)
    expect(
      await destroyTerraformWorkspace({ ...service, tfStatePath: null } as any, provider, logger())
    ).toBe(false);

    // state path recorded but the workspace is gone
    fsMock.access.mockRejectedValue(new Error('ENOENT'));
    expect(await destroyTerraformWorkspace(service, provider, logger())).toBe(false);
  });

  it('runs terraform destroy and always cleans up keys + credentials', async () => {
    fsMock.access.mockResolvedValue(undefined);
    sshKeygenMock.generateEphemeralKeyPair.mockResolvedValue({ privateKeyPath: '/keys/eph' });
    runnerMock.destroy.mockResolvedValue({ success: true });

    const signal = new AbortController().signal;
    expect(await destroyTerraformWorkspace(service, provider, logger(), signal)).toBe(true);

    expect(runnerMock.destroy).toHaveBeenCalledWith('/ws/org/svc-1');
    expect(sshKeygenMock.cleanupEphemeralKeyPair).toHaveBeenCalledWith('/keys/eph');
    expect(tfMock.cleanupProviderCredentials).toHaveBeenCalledWith('/ws/org/svc-1');

    // abort wiring
    const abortListener = (runnerMock.on.mock.calls as any[]).length; // 'log' handler
    expect(abortListener).toBeGreaterThanOrEqual(1);
  });

  it('reports failure when terraform destroy errors', async () => {
    fsMock.access.mockResolvedValue(undefined);
    sshKeygenMock.generateEphemeralKeyPair.mockResolvedValue({ privateKeyPath: '/keys/eph' });
    runnerMock.destroy.mockResolvedValue({ success: false, error: 'state locked' });

    const log = logger();
    expect(await destroyTerraformWorkspace(service, provider, log)).toBe(false);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('state locked'));
  });
});

describe('destroyVmsViaProviderApi', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValue({ ok: true, text: async () => '' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('skips non-Proxmox providers, terraform-less defs and completed destroys', async () => {
    await destroyVmsViaProviderApi(service, provider, logger(), true);
    expect(fetchMock).not.toHaveBeenCalled();

    await destroyVmsViaProviderApi(service, { type: 'HETZNER' } as any, logger(), false);
    expect(fetchMock).not.toHaveBeenCalled();

    catalogMock.getServiceDefinition.mockResolvedValueOnce({ terraform: undefined });
    await destroyVmsViaProviderApi(service, provider, logger(), false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('collects VM ids from vmId and outputs, then stops and purges', async () => {
    const svc = {
      ...service,
      outputs: {
        db_vm_id: { value: 105 },
        web_vm_id: 110,
        other: 'x',
        bogus_vm_id: 'not-a-number',
      },
    };

    await destroyVmsViaProviderApi(
      svc as any,
      { type: 'PROXMOX', credentials: { apiToken: 'root@pam!ci=secret' } } as any,
      logger(),
      false
    );

    const urls = fetchMock.mock.calls.map((c) => c[0]);
    // stop + delete per VM (100, 105, 110)
    expect(urls.filter((u) => u.includes('/status/stop'))).toHaveLength(3);
    expect(urls.filter((u) => u.includes('purge=1'))).toHaveLength(3);
  }, 20000);

  it('warns without an API token instead of calling the API', async () => {
    const log = logger();
    await destroyVmsViaProviderApi(
      service,
      { type: 'PROXMOX', credentials: {} } as any,
      log,
      false
    );
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('no API token'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses tokenId/tokenSecret pairs when no combined token exists', async () => {
    const authFetch = vi.fn().mockResolvedValue({ ok: true, text: async () => '' });
    vi.stubGlobal('fetch', authFetch);

    await destroyVmsViaProviderApi(
      { ...service, vmId: 200, outputs: null } as any,
      {
        type: 'PROXMOX',
        credentials: {
          endpoint: 'https://pve:8006',
          defaultNode: 'node1',
          tokenId: 'u@r!t',
          tokenSecret: 's',
        },
      } as any,
      logger(),
      false
    );

    const [, opts] = authFetch.mock.calls[0];
    expect(opts.headers.Authorization).toBe('PVEAPIToken=u@r!t=s');
    expect(authFetch.mock.calls[0][0]).toContain('/nodes/node1/qemu/200/status/stop');
    vi.unstubAllGlobals();
  }, 20000);
});

describe('cleanupAfterDestroy', () => {
  const baseService: any = { ...service, secretsBackend: null };

  it('removes the workspace and cleans registered agents/databases', async () => {
    secretsManagerMock.getSecretsManager.mockResolvedValue({
      backend: 'openbao',
      capabilities: { agentTemplates: true, databaseEngine: true },
      cleanupAgent: vi.fn().mockResolvedValue(undefined),
      unregisterDatabase: vi.fn().mockResolvedValue(undefined),
    });

    await cleanupAfterDestroy(baseService, logger());

    expect(fsMock.rm).toHaveBeenCalledWith('/ws/org/svc-1', { recursive: true, force: true });
    const mgr = await secretsManagerMock.getSecretsManager.mock.results[0].value;
    expect(mgr.cleanupAgent).toHaveBeenCalledWith('svc-1');
    expect(mgr.unregisterDatabase).toHaveBeenCalledWith('svc-1');
  });

  it('removes KV secrets for external backends and tolerates cleanup errors', async () => {
    const deleteServiceSecrets = vi.fn().mockRejectedValue(new Error('backend down'));
    secretsManagerMock.getSecretsManager.mockResolvedValue({
      backend: 'infisical',
      capabilities: { agentTemplates: false, databaseEngine: false },
      deleteServiceSecrets,
    });

    const log = logger();
    await cleanupAfterDestroy({ ...baseService, secretsBackend: 'infisical' } as any, log);

    expect(deleteServiceSecrets).toHaveBeenCalledWith('postgres', 'svc-1');
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to clean up secrets'));
  });

  it('reverts auth to bootstrap mode when destroying Keycloak', async () => {
    secretsManagerMock.getSecretsManager.mockResolvedValue(null);
    configMock.getConfig.mockResolvedValue({ enabled: true });
    catalogMock.getServiceDefinition.mockResolvedValue({ skipCloudflareDns: true });

    const log = logger();
    await cleanupAfterDestroy({ ...baseService, catalogSlug: 'keycloak' } as any, log);

    expect(configMock.deleteConfig).toHaveBeenCalledWith('auth.keycloak');
    expect(invalidateMock).toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith('Keycloak auth disabled — reverted to bootstrap mode');
    // opted out of CF cleanup
    expect(cloudflareMock.cleanupServiceDns).not.toHaveBeenCalled();
  });

  it('runs CF cleanup unless the definition opts out', async () => {
    secretsManagerMock.getSecretsManager.mockResolvedValue(null);
    catalogMock.getServiceDefinition.mockResolvedValue({ skipCloudflareDns: false });

    await cleanupAfterDestroy(baseService, logger());
    expect(cloudflareMock.cleanupServiceDns).toHaveBeenCalledWith(baseService, expect.anything());
  });
});
