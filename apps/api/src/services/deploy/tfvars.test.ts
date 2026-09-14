import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('fs/promises', () => ({
  access: vi.fn(),
  copyFile: vi.fn(),
  chmod: vi.fn(),
  readFile: vi.fn(),
}));

vi.mock('./terraform.js', () => ({
  // Fresh object per call — mockResolvedValue would share one reference
  // and leak tfvars mutations across tests.
  buildTfVars: vi.fn(async () => ({ base: 'var' })),
}));

vi.mock('./secrets.js', () => ({
  injectAgentCredentialsIntoTfVars: vi.fn().mockResolvedValue(undefined),
}));

import { access, copyFile, chmod, readFile } from 'fs/promises';
import { buildTfVars } from './terraform.js';
import { injectAgentCredentialsIntoTfVars } from './secrets.js';
import { buildDeployTfVars, applyDeploymentStrategy } from './tfvars.js';

const accessMock = access as unknown as ReturnType<typeof vi.fn>;
const copyFileMock = copyFile as unknown as ReturnType<typeof vi.fn>;
const chmodMock = chmod as unknown as ReturnType<typeof vi.fn>;
const readFileMock = readFile as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
} as any;

const service = {
  id: 'svc-1',
  catalogSlug: 'openbao',
  deploymentMode: 'standard',
  activeColor: null,
  canaryWeight: null,
} as any;

const definition = { name: 'OpenBao' } as any;

function provider(overrides: Record<string, unknown> = {}) {
  return {
    type: 'PROXMOX',
    credentials: { sshJumpHost: 'root@192.168.1.156', ...overrides },
  } as any;
}

describe('buildDeployTfVars', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accessMock.mockRejectedValue(new Error('no mounted key'));
    readFileMock.mockRejectedValue(new Error('no versions file'));
  });

  it('builds tfvars and injects agent credentials', async () => {
    const tfvars = await buildDeployTfVars(
      service,
      definition,
      provider(),
      { hostname: 'bao' },
      { domain: 'x.dev' },
      new Map(),
      '/ws/svc-1',
      logger
    );
    expect(buildTfVars).toHaveBeenCalled();
    expect(injectAgentCredentialsIntoTfVars).toHaveBeenCalledWith(
      service,
      definition,
      tfvars,
      logger
    );
    expect(tfvars['base']).toBe('var');
  });

  it('injects the bastion key copy path when the mounted key exists', async () => {
    accessMock.mockResolvedValue(undefined);
    const tfvars = await buildDeployTfVars(
      service,
      definition,
      provider(),
      {},
      {},
      new Map(),
      '/ws/svc-1',
      logger
    );
    expect(copyFileMock).toHaveBeenCalled();
    expect(chmodMock).toHaveBeenCalledWith('/ws/svc-1/.bastion-key', 0o600);
    expect(tfvars['ssh_bastion_key_path']).toBe('/ws/svc-1/.bastion-key');
  });

  it('falls back to the workspace key path when the mounted key is absent', async () => {
    const tfvars = await buildDeployTfVars(
      service,
      definition,
      provider({ sshPrivateKey: 'KEY' }),
      {},
      {},
      new Map(),
      '/ws/svc-1',
      logger
    );
    expect(tfvars['ssh_bastion_key_path']).toBe('/ws/svc-1/.proxmox-ssh-key');
    expect(copyFileMock).not.toHaveBeenCalled();
  });

  it('omits the bastion key when nothing is available', async () => {
    const tfvars = await buildDeployTfVars(
      service,
      definition,
      provider(),
      {},
      {},
      new Map(),
      '/ws/svc-1',
      logger
    );
    expect(tfvars['ssh_bastion_key_path']).toBeUndefined();
  });

  it('skips the bastion key for non-PROXMOX providers', async () => {
    const tfvars = await buildDeployTfVars(
      service,
      definition,
      { type: 'HETZNER', credentials: {} },
      {},
      {},
      new Map(),
      '/ws/svc-1',
      logger
    );
    expect(tfvars['ssh_bastion_key_path']).toBeUndefined();
    expect(accessMock).not.toHaveBeenCalled();
  });

  it('injects the pinned version for the service slug', async () => {
    readFileMock.mockResolvedValue(JSON.stringify({ openbao: '1.15.2' }));
    const tfvars = await buildDeployTfVars(
      service,
      definition,
      provider(),
      {},
      {},
      new Map(),
      '/ws/svc-1',
      logger
    );
    expect(tfvars['openbao_version']).toBe('1.15.2');
  });

  it('never overwrites a version already set by buildTfVars', async () => {
    (buildTfVars as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      openbao_version: '9.9.9',
    });
    readFileMock.mockResolvedValue(JSON.stringify({ openbao: '1.15.2' }));
    const tfvars = await buildDeployTfVars(
      service,
      definition,
      provider(),
      {},
      {},
      new Map(),
      '/ws/svc-1',
      logger
    );
    expect(tfvars['openbao_version']).toBe('9.9.9');
  });

  it('tolerates a missing versions.json', async () => {
    const tfvars = await buildDeployTfVars(
      service,
      definition,
      provider(),
      {},
      {},
      new Map(),
      '/ws/svc-1',
      logger
    );
    expect(tfvars['openbao_version']).toBeUndefined();
  });

  it('passes the deployment strategy through to the tfvars', async () => {
    const tfvars = await buildDeployTfVars(
      { ...service, deploymentMode: 'canary', canaryWeight: 25 },
      definition,
      provider(),
      {},
      {},
      new Map(),
      '/ws/svc-1',
      logger
    );
    expect(tfvars['deployment_mode']).toBe('canary');
    expect(tfvars['canary_weight']).toBe(25);
  });
});

describe('applyDeploymentStrategy', () => {
  it('is re-exported and unchanged', () => {
    const tfvars: Record<string, unknown> = {};
    applyDeploymentStrategy(tfvars, {
      deploymentMode: 'blue-green',
      activeColor: 'blue',
      canaryWeight: null,
    });
    expect(tfvars['deployment_mode']).toBe('blue-green');
  });
});
