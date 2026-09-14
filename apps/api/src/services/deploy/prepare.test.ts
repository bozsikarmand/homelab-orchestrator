import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { update: vi.fn().mockResolvedValue({}) },
}));

vi.mock('../terraform/runner.js', () => ({
  TerraformRunner: vi.fn(),
}));

vi.mock('./terraform.js', () => ({
  writeProviderConfig: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../ssh-keygen.js', () => ({
  generateEphemeralKeyPair: vi
    .fn()
    .mockResolvedValue({ privateKeyPath: '/tmp/k0', publicKey: 'k' }),
  generateEphemeralKeyPairs: vi
    .fn()
    .mockResolvedValue(new Map([['db', { privateKeyPath: '/tmp/kdb' }]])),
}));

vi.mock('./utils.js', () => ({
  getVmPrefixes: vi.fn().mockReturnValue([]),
}));

import { serviceRepository } from '../../repositories/service.js';
import { writeProviderConfig } from './terraform.js';
import { generateEphemeralKeyPair, generateEphemeralKeyPairs } from '../ssh-keygen.js';
import { getVmPrefixes } from './utils.js';
import { prepareDeployWorkspace } from './prepare.js';

const getVmPrefixesMock = getVmPrefixes as unknown as ReturnType<typeof vi.fn>;
const updateMock = serviceRepository.update as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  progress: vi.fn().mockResolvedValue(undefined),
  log: vi.fn().mockResolvedValue(undefined),
} as any;

const service = {
  id: 'svc-1',
  orgId: 'org-1',
  catalogSlug: 'openbao',
  config: {},
} as any;

const definition = { name: 'OpenBao' } as any;
const provider = { type: 'PROXMOX', credentials: {} } as any;

function runner() {
  return {
    prepareWorkspace: vi.fn().mockResolvedValue('/ws/svc-1'),
    writeBackendConfig: vi.fn().mockResolvedValue(undefined),
  };
}

describe('prepareDeployWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getVmPrefixesMock.mockReturnValue([]);
  });

  it('prepares the workspace, backend schema and provider config', async () => {
    const r = runner();
    const result = await prepareDeployWorkspace(service, definition, provider, r as any, logger);

    expect(r.prepareWorkspace).toHaveBeenCalledWith('org-1', 'svc-1', 'openbao');
    expect(r.writeBackendConfig).toHaveBeenCalledWith('/ws/svc-1', 'tf_state_svc-1');
    expect(writeProviderConfig).toHaveBeenCalledWith('/ws/svc-1', provider);
    expect(result.workspacePath).toBe('/ws/svc-1');
  });

  it('saves the workspace path on the service record early (for later destroy)', async () => {
    const r = runner();
    await prepareDeployWorkspace(service, definition, provider, r as any, logger);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { tfStatePath: '/ws/svc-1' },
    });
  });

  it('generates a single ephemeral key for single-VM services', async () => {
    const r = runner();
    const result = await prepareDeployWorkspace(service, definition, provider, r as any, logger);
    expect(generateEphemeralKeyPair).toHaveBeenCalledWith('/ws/svc-1');
    expect(generateEphemeralKeyPairs).not.toHaveBeenCalled();
    expect(result.ephemeralKeys.get('')).toEqual({ privateKeyPath: '/tmp/k0', publicKey: 'k' });
  });

  it('generates one key per VM prefix for multi-VM services', async () => {
    getVmPrefixesMock.mockReturnValue(['db', 'web']);
    const r = runner();
    const result = await prepareDeployWorkspace(service, definition, provider, r as any, logger);
    expect(generateEphemeralKeyPairs).toHaveBeenCalledWith('/ws/svc-1', ['db', 'web']);
    expect(generateEphemeralKeyPair).not.toHaveBeenCalled();
    expect(result.ephemeralKeys.get('db')).toEqual({ privateKeyPath: '/tmp/kdb' });
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('2 ephemeral SSH key pairs'));
  });

  it('honours the TF_BACKEND_PG_SCHEMA_PREFIX override', async () => {
    const original = process.env.TF_BACKEND_PG_SCHEMA_PREFIX;
    process.env.TF_BACKEND_PG_SCHEMA_PREFIX = 'ci_tf';
    try {
      const r = runner();
      await prepareDeployWorkspace(service, definition, provider, r as any, logger);
      expect(r.writeBackendConfig).toHaveBeenCalledWith('/ws/svc-1', 'ci_tf_svc-1');
    } finally {
      if (original === undefined) delete process.env.TF_BACKEND_PG_SCHEMA_PREFIX;
      else process.env.TF_BACKEND_PG_SCHEMA_PREFIX = original;
    }
  });
});
