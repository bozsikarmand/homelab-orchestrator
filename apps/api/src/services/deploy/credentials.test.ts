import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./ssh.js', () => ({
  runPostDeploy: vi.fn().mockResolvedValue({ init_token: 'tok' }),
}));

vi.mock('../secrets-manager.js', () => ({
  getSecretsManager: vi.fn(),
}));

vi.mock('../config.js', () => ({
  encryptAsync: vi.fn().mockResolvedValue('encrypted-blob'),
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { update: vi.fn().mockResolvedValue({}) },
}));

import { runPostDeploy } from './ssh.js';
import { getSecretsManager } from '../secrets-manager.js';
import { encryptAsync } from '../config.js';
import { serviceRepository } from '../../repositories/service.js';
import { collectAndStoreCredentials } from './credentials.js';

const getSecretsManagerMock = getSecretsManager as unknown as ReturnType<typeof vi.fn>;
const runPostDeployMock = runPostDeploy as unknown as ReturnType<typeof vi.fn>;
const updateMock = serviceRepository.update as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  progress: vi.fn().mockResolvedValue(undefined),
  log: vi.fn().mockResolvedValue(undefined),
} as any;

const service = { id: 'svc-1', catalogSlug: 'openbao' } as any;
const provider = { type: 'PROXMOX', credentials: {} } as any;
const definition = {
  name: 'OpenBao',
  variables: [
    { name: 'admin_password', generate: true },
    { name: 'hostname', type: 'string' },
    { name: 'gemini_api_key', type: 'password' },
  ],
  terraform: { variableMapping: {} },
} as any;
const ephemeralKeys = new Map([['', { privateKeyPath: '/tmp/k' }]]);

function secretsMgr(overrides: Record<string, unknown> = {}) {
  return {
    backend: 'openbao',
    writeServiceSecrets: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function call(
  tfvars: Record<string, unknown> = {},
  serviceConfig: Record<string, unknown> = {},
  ipAddress: string | null = '10.0.0.5',
  def: any = definition
) {
  return collectAndStoreCredentials(
    service,
    def,
    provider,
    tfvars,
    serviceConfig,
    ipAddress,
    ephemeralKeys,
    logger
  );
}

describe('collectAndStoreCredentials', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSecretsManagerMock.mockResolvedValue(secretsMgr());
  });

  it('collects nothing and stores nothing for definitions without postDeploy', async () => {
    const result = await call();
    expect(result.collected).toEqual({});
    expect(result.generated).toEqual({});
    expect(runPostDeployMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('skips collection without an IP address', async () => {
    const def = { ...definition, postDeploy: [{ type: 'ssh', command: 'cat /x', saveAs: 'x' }] };
    await call({}, {}, null, def);
    expect(runPostDeployMock).not.toHaveBeenCalled();
  });

  it('runs postDeploy steps and merges collected credentials', async () => {
    const def = {
      ...definition,
      postDeploy: [{ type: 'ssh', command: 'cat /root/token', saveAs: 'init_token' }],
    };
    const result = await call({}, {}, '10.0.0.5', def);
    expect(runPostDeployMock).toHaveBeenCalledWith(
      def.postDeploy,
      '10.0.0.5',
      { privateKeyPath: '/tmp/k' },
      provider,
      logger
    );
    expect(result.collected).toEqual({ init_token: 'tok' });
  });

  it('collects generated passwords from tfvars and user secrets from the config', async () => {
    const result = await call(
      { admin_password: 'generated-pw' },
      { gemini_api_key: 'user-secret' }
    );
    expect(result.generated['admin_password']).toBe('generated-pw');
    expect(result.generated['gemini_api_key']).toBe('user-secret');
  });

  it('prefers the mapped tfvars name for generated variables', async () => {
    const def = {
      ...definition,
      terraform: { variableMapping: { admin_password: 'vault_admin_password' } },
    };
    const result = await call({ vault_admin_password: 'mapped-pw' }, {}, '10.0.0.5', def);
    expect(result.generated['admin_password']).toBe('mapped-pw');
  });

  it('stores everything via the secrets manager when available', async () => {
    const mgr = secretsMgr();
    getSecretsManagerMock.mockResolvedValue(mgr);
    await call({ admin_password: 'g' }, { gemini_api_key: 's' });
    expect(mgr.writeServiceSecrets).toHaveBeenCalledWith('openbao', 'svc-1', {
      admin_password: 'g',
      gemini_api_key: 's',
    });
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { secretsBackend: 'openbao' },
    });
    expect(encryptAsync).not.toHaveBeenCalled();
  });

  it('falls back to local encrypted storage when the manager is missing', async () => {
    getSecretsManagerMock.mockResolvedValue(null);
    await call({ admin_password: 'g' });
    expect(encryptAsync).toHaveBeenCalled();
    const calls = updateMock.mock.calls.map((c) => c[0].data);
    expect(calls).toContainEqual({ credentials: 'encrypted-blob' });
    expect(calls).toContainEqual({ secretsBackend: 'local' });
  });

  it('falls back locally when the secrets manager write throws', async () => {
    const mgr = secretsMgr({
      writeServiceSecrets: vi.fn().mockRejectedValue(new Error('bao down')),
    });
    getSecretsManagerMock.mockResolvedValue(mgr);
    await call({ admin_password: 'g' });
    expect(encryptAsync).toHaveBeenCalled();
  });

  it('stores nothing when there is nothing to store', async () => {
    await call({}, {});
    expect(getSecretsManagerMock).not.toHaveBeenCalled();
    expect(encryptAsync).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });
});
