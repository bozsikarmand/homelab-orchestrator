import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('fs/promises', () => ({
  access: vi.fn(),
  rm: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../terraform/runner.js', () => ({
  TerraformRunner: vi.fn(),
}));

vi.mock('./terraform.js', () => ({
  buildTfEnv: vi.fn().mockReturnValue({}),
  writeProviderConfig: vi.fn().mockResolvedValue(undefined),
  cleanupProviderCredentials: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../ssh-keygen.js', () => ({
  generateEphemeralKeyPair: vi
    .fn()
    .mockResolvedValue({ privateKeyPath: '/tmp/k0', publicKey: 'k' }),
  generateEphemeralKeyPairs: vi
    .fn()
    .mockResolvedValue(new Map([['db', { privateKeyPath: '/tmp/kdb' }]])),
  cleanupEphemeralKeyPair: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../catalog.js', () => ({
  getServiceDefinition: vi.fn(),
}));

vi.mock('../secrets-manager.js', () => ({
  getSecretsManager: vi.fn(),
}));

vi.mock('../config.js', () => ({
  getConfigService: vi.fn(),
}));

vi.mock('../../middleware/auth.js', () => ({
  invalidateAuthModeCache: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./cloudflare.js', () => ({
  cleanupServiceDns: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./utils.js', () => ({
  getVmPrefixes: vi.fn().mockReturnValue([]),
}));

import { access, rm } from 'fs/promises';
import { TerraformRunner } from '../terraform/runner.js';
import { cleanupProviderCredentials, writeProviderConfig } from './terraform.js';
import {
  generateEphemeralKeyPair,
  generateEphemeralKeyPairs,
  cleanupEphemeralKeyPair,
} from '../ssh-keygen.js';
import { getServiceDefinition } from '../catalog.js';
import { getSecretsManager } from '../secrets-manager.js';
import { getConfigService } from '../config.js';
import { invalidateAuthModeCache } from '../../middleware/auth.js';
import { cleanupServiceDns } from './cloudflare.js';
import { getVmPrefixes } from './utils.js';
import {
  destroyTerraformWorkspace,
  destroyVmsViaProviderApi,
  cleanupAfterDestroy,
} from './destroy.js';

const accessMock = access as unknown as ReturnType<typeof vi.fn>;
const runnerDestroyMock = vi.fn();
const RunnerMock = TerraformRunner as unknown as ReturnType<typeof vi.fn>;
const getSecretsManagerMock = getSecretsManager as unknown as ReturnType<typeof vi.fn>;
const getDefMock = getServiceDefinition as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  progress: vi.fn().mockResolvedValue(undefined),
  log: vi.fn().mockResolvedValue(undefined),
} as any;

const provider = {
  type: 'PROXMOX',
  credentials: {
    endpoint: 'https://pve:8006/api2/json',
    tokenId: 'deploy@pve!ci',
    tokenSecret: 'secret',
    defaultNode: 'pve',
  },
} as any;

function service(overrides: Record<string, unknown> = {}) {
  return {
    id: 'svc-1',
    orgId: 'org-1',
    catalogSlug: 'openbao',
    tfStatePath: '/ws/svc-1',
    config: {},
    outputs: {},
    secretsBackend: 'openbao',
    ...overrides,
  } as any;
}

describe('destroyTerraformWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Non-arrow function: `new TerraformRunner()` requires a constructable.
    RunnerMock.mockImplementation(function () {
      return { on: vi.fn(), destroy: runnerDestroyMock };
    });
    getDefMock.mockResolvedValue(null);
    accessMock.mockResolvedValue(undefined);
    runnerDestroyMock.mockResolvedValue({ success: true });
  });

  it('skips with a warning when there is no state path', async () => {
    const result = await destroyTerraformWorkspace(
      service({ tfStatePath: null }),
      provider,
      logger
    );
    expect(result).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('No terraform state path'));
    expect(RunnerMock).not.toHaveBeenCalled();
  });

  it('skips when the workspace directory does not exist', async () => {
    accessMock.mockRejectedValue(new Error('gone'));
    const result = await destroyTerraformWorkspace(service(), provider, logger);
    expect(result).toBe(false);
    expect(RunnerMock).not.toHaveBeenCalled();
  });

  it('runs terraform destroy and cleans up keys and credentials', async () => {
    const result = await destroyTerraformWorkspace(service(), provider, logger);
    expect(result).toBe(true);
    expect(writeProviderConfig).toHaveBeenCalledWith('/ws/svc-1', provider);
    expect(generateEphemeralKeyPair).toHaveBeenCalledWith('/ws/svc-1');
    expect(runnerDestroyMock).toHaveBeenCalledWith('/ws/svc-1');
    expect(cleanupEphemeralKeyPair).toHaveBeenCalledWith('/tmp/k0');
    expect(cleanupProviderCredentials).toHaveBeenCalledWith('/ws/svc-1');
  });

  it('generates one key per VM prefix for multi-VM services', async () => {
    (getVmPrefixes as unknown as ReturnType<typeof vi.fn>).mockReturnValue(['db', 'web']);
    getDefMock.mockResolvedValue({ variables: [] });
    await destroyTerraformWorkspace(service(), provider, logger);
    expect(generateEphemeralKeyPairs).toHaveBeenCalledWith('/ws/svc-1', ['db', 'web']);
    expect(generateEphemeralKeyPair).not.toHaveBeenCalled();
    expect(cleanupEphemeralKeyPair).toHaveBeenCalledWith('/tmp/kdb');
  });

  it('reports failure when terraform destroy fails', async () => {
    runnerDestroyMock.mockResolvedValue({ success: false, error: 'state locked' });
    const result = await destroyTerraformWorkspace(service(), provider, logger);
    expect(result).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('state locked'));
    // cleanup still runs
    expect(cleanupEphemeralKeyPair).toHaveBeenCalled();
  });

  it('cleans up keys even when destroy throws', async () => {
    runnerDestroyMock.mockRejectedValue(new Error('boom'));
    await expect(destroyTerraformWorkspace(service(), provider, logger)).rejects.toThrow('boom');
    expect(cleanupEphemeralKeyPair).toHaveBeenCalled();
    expect(cleanupProviderCredentials).toHaveBeenCalled();
  });
});

describe('destroyVmsViaProviderApi', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValue({ ok: true, text: () => Promise.resolve('') });
    getDefMock.mockResolvedValue({ terraform: {} });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('does nothing when terraform destroy succeeded', async () => {
    await destroyVmsViaProviderApi(service(), provider, logger, true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does nothing for non-PROXMOX providers', async () => {
    await destroyVmsViaProviderApi(service(), { type: 'HETZNER', credentials: {} }, logger, false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does nothing for terraform-less services', async () => {
    getDefMock.mockResolvedValue(null);
    await destroyVmsViaProviderApi(service(), provider, logger, false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('collects vm ids from the record and outputs, then stops and deletes each', async () => {
    vi.useFakeTimers();
    const svc = service({
      vmId: 105,
      outputs: {
        vm_id: { value: 106 },
        db_vm_id: 108,
        not_a_vm_id_key: 1,
      },
    });
    const pending = destroyVmsViaProviderApi(svc, provider, logger, false);
    await vi.advanceTimersByTimeAsync(20000);
    await pending;
    vi.useRealTimers();
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    for (const id of [105, 106, 108]) {
      expect(urls.some((u) => u.includes(`/qemu/${id}/status/stop`))).toBe(true);
      expect(urls.some((u) => u.includes(`/qemu/${id}?purge=1`))).toBe(true);
    }
    expect(urls.some((u) => u.includes('not_a_vm_id'))).toBe(false);
    const auth = fetchMock.mock.calls[0][1].headers.Authorization;
    expect(auth).toBe('PVEAPIToken=deploy@pve!ci=secret');
  });

  it('warns and returns without calls when there is no API token', async () => {
    const noToken = { type: 'PROXMOX', credentials: { endpoint: 'https://pve' } };
    await destroyVmsViaProviderApi(service({ vmId: 105 }), noToken, logger, false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('no API token'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports API-level destroy failures without throwing', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue({ ok: false, text: () => Promise.resolve('permission denied') });
    const pending = destroyVmsViaProviderApi(service({ vmId: 105 }), provider, logger, false);
    await vi.advanceTimersByTimeAsync(20000);
    await pending;
    vi.useRealTimers();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('permission denied'));
  });

  it('ignores non-numeric and zero vm id outputs', async () => {
    await destroyVmsViaProviderApi(
      service({ outputs: { vm_id: 'abc', db_vm_id: 0 } }),
      provider,
      logger,
      false
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('cleanupAfterDestroy', () => {
  const deleteConfig = vi.fn().mockResolvedValue(undefined);
  const deleteServiceSecrets = vi.fn().mockResolvedValue(undefined);
  const cleanupAgent = vi.fn().mockResolvedValue(undefined);
  const unregisterDatabase = vi.fn().mockResolvedValue(undefined);

  function mgr(overrides: Record<string, unknown> = {}) {
    return {
      backend: 'openbao',
      capabilities: { agentTemplates: true, databaseEngine: true },
      deleteServiceSecrets,
      cleanupAgent,
      unregisterDatabase,
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    getSecretsManagerMock.mockResolvedValue(mgr());
    getDefMock.mockResolvedValue({ skipCloudflareDns: false });
    getConfigServiceMock({
      getConfig: vi.fn().mockResolvedValue(null),
      deleteConfig,
      getOrgDomain: vi.fn().mockResolvedValue('x.dev'),
    });
  });

  function getConfigServiceMock(implementation: Record<string, unknown>) {
    (getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue(implementation);
  }

  it('removes the terraform workspace directory', async () => {
    await cleanupAfterDestroy(service(), logger);
    expect(rm).toHaveBeenCalledWith('/ws/svc-1', { recursive: true, force: true });
  });

  it('cleans agents, database registrations and KV secrets in the backend', async () => {
    await cleanupAfterDestroy(service(), logger);
    expect(cleanupAgent).toHaveBeenCalledWith('svc-1');
    expect(unregisterDatabase).toHaveBeenCalledWith('svc-1');
    expect(deleteServiceSecrets).toHaveBeenCalledWith('openbao', 'svc-1');
  });

  it('skips KV deletion for locally-stored secrets', async () => {
    await cleanupAfterDestroy(service({ secretsBackend: 'local' }), logger);
    expect(deleteServiceSecrets).not.toHaveBeenCalled();
  });

  it('reverts Keycloak auth to bootstrap mode when configured', async () => {
    getConfigServiceMock({
      getConfig: vi.fn().mockResolvedValue({ issuerUrl: 'https://auth.x.dev' }),
      deleteConfig,
    });
    await cleanupAfterDestroy(service({ catalogSlug: 'keycloak' }), logger);
    expect(deleteConfig).toHaveBeenCalledWith('auth.keycloak');
    expect(invalidateAuthModeCache).toHaveBeenCalled();
  });

  it('leaves auth alone when Keycloak was not configured', async () => {
    await cleanupAfterDestroy(service({ catalogSlug: 'keycloak' }), logger);
    expect(deleteConfig).not.toHaveBeenCalled();
    expect(invalidateAuthModeCache).not.toHaveBeenCalled();
  });

  it('cleans Cloudflare DNS unless the service opts out', async () => {
    await cleanupAfterDestroy(service(), logger);
    expect(cleanupServiceDns).toHaveBeenCalledWith(service(), logger);

    getDefMock.mockResolvedValue({ skipCloudflareDns: true });
    await cleanupAfterDestroy(service(), logger);
    expect(cleanupServiceDns).toHaveBeenCalledTimes(1);
  });

  it('tolerates secrets-backend failures without aborting the chain', async () => {
    getSecretsManagerMock.mockRejectedValue(new Error('bao unreachable'));
    await cleanupAfterDestroy(service(), logger);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('bao unreachable'));
    expect(cleanupServiceDns).toHaveBeenCalled();
  });
});
