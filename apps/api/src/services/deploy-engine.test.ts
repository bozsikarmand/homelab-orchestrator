import { describe, it, expect, vi } from 'vitest';
import { DeployEngine, getDeployEngine } from './deploy-engine.js';

// Mock heavy dependencies so the module can be imported in tests
vi.mock('../lib/prisma.js', () => ({
  prisma: {
    service: { update: vi.fn(), findFirst: vi.fn() },
  },
}));

vi.mock('./terraform/runner.js', () => ({
  TerraformRunner: vi.fn().mockImplementation(() => ({
    on: vi.fn(),
    prepareWorkspace: vi.fn().mockResolvedValue('/tmp/workspace'),
    writeTfvars: vi.fn(),
    init: vi.fn().mockResolvedValue({ success: true }),
    apply: vi.fn().mockResolvedValue({ success: true }),
    getOutput: vi.fn().mockResolvedValue({}),
    destroy: vi.fn().mockResolvedValue({ success: true }),
  })),
}));

vi.mock('./config.js', () => ({
  getConfigService: vi.fn().mockReturnValue({
    getConfig: vi.fn().mockResolvedValue(undefined),
    getOrgSettings: vi.fn().mockResolvedValue({}),
  }),
  encryptAsync: vi.fn().mockResolvedValue('encrypted'),
}));

vi.mock('./openbao-factory.js', () => ({
  getOpenBaoClient: vi.fn().mockResolvedValue(null),
}));

vi.mock('./ssh-keygen.js', () => ({
  generateEphemeralKeyPair: vi.fn().mockResolvedValue({
    publicKey: 'ssh-rsa AAAAB3NzaC1',
    privateKeyPath: '/tmp/key',
  }),
  generateEphemeralKeyPairs: vi.fn().mockResolvedValue(new Map()),
  cleanupEphemeralKeyPair: vi.fn(),
}));

vi.mock('./deploy/ssh.js', () => ({
  buildSshArgs: vi.fn().mockReturnValue([]),
  resolveProviderKeyPath: vi.fn().mockReturnValue('/tmp/key'),
  runPostDeploy: vi.fn().mockResolvedValue({}),
  PROVIDER_KEY_PATH: '/tmp/key',
}));

vi.mock('./deploy/terraform.js', () => ({
  buildTfEnv: vi.fn().mockReturnValue({}),
  buildTfVars: vi.fn().mockResolvedValue({}),
  writeProviderConfig: vi.fn(),
}));

vi.mock('./deploy/cloudflare.js', () => ({
  configureServiceDns: vi.fn().mockResolvedValue(undefined),
  installCloudflared: vi.fn().mockResolvedValue(undefined),
  cleanupServiceDns: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./deploy/secrets.js', () => ({
  registerDynamicDatabase: vi.fn().mockResolvedValue(undefined),
  installSecretsAgent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./deploy/utils.js', () => ({
  getVmPrefixes: vi.fn().mockReturnValue(['']),
  inferGateway: vi.fn().mockReturnValue('10.0.0.1'),
}));

describe('getDeployEngine', () => {
  it('returns the same singleton instance on repeated calls', () => {
    const first = getDeployEngine();
    const second = getDeployEngine();
    expect(second).toBe(first);
  });
});

describe('DeployEngine', () => {
  it('can be instantiated', () => {
    const engine = new DeployEngine();
    expect(engine).toBeInstanceOf(DeployEngine);
  });
});
