import { vi, describe, it, expect, beforeEach } from 'vitest';

const runnerMock = vi.hoisted(() => ({
  on: vi.fn(),
  cancel: vi.fn(),
  writeTfvars: vi.fn().mockResolvedValue(undefined),
  init: vi.fn(),
  apply: vi.fn(),
  getOutput: vi.fn(),
  destroy: vi.fn(),
}));
vi.mock('./terraform/runner.js', () => ({
  TerraformRunner: vi.fn(function () {
    return runnerMock;
  }),
}));

const tfMock = vi.hoisted(() => ({
  buildTfEnv: vi.fn().mockReturnValue({ TF_ENV: '1' }),
  writeProviderConfig: vi.fn().mockResolvedValue(undefined),
  cleanupProviderCredentials: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./deploy/terraform.js', () => tfMock);

const destroyModuleMock = vi.hoisted(() => ({
  destroyTerraformWorkspace: vi.fn(),
  destroyVmsViaProviderApi: vi.fn(),
  cleanupAfterDestroy: vi.fn(),
}));
vi.mock('./deploy/destroy.js', () => destroyModuleMock);

const containerMock = vi.hoisted(() => ({
  deployContainer: vi.fn(),
  destroyContainer: vi.fn(),
}));
vi.mock('./deploy/container.js', () => containerMock);

const prepareMock = vi.hoisted(() => ({ prepareDeployWorkspace: vi.fn() }));
vi.mock('./deploy/prepare.js', () => prepareMock);

const serviceConfigMock = vi.hoisted(() => ({ resolveServiceConfig: vi.fn() }));
vi.mock('./deploy/service-config.js', () => serviceConfigMock);

const tfvarsBuilderMock = vi.hoisted(() => ({ buildDeployTfVars: vi.fn() }));
vi.mock('./deploy/tfvars.js', () => ({
  buildDeployTfVars: tfvarsBuilderMock.buildDeployTfVars,
  applyDeploymentStrategy: vi.fn(),
}));

const outputsMock = vi.hoisted(() => ({ recordDeployOutputs: vi.fn() }));
vi.mock('./deploy/outputs.js', () => outputsMock);

const credentialsMock = vi.hoisted(() => ({ collectAndStoreCredentials: vi.fn() }));
vi.mock('./deploy/credentials.js', () => credentialsMock);

const postDeployMock = vi.hoisted(() => ({ runPostDeployHooks: vi.fn() }));
vi.mock('./deploy/post-deploy.js', () => postDeployMock);

const importVmMock = vi.hoisted(() => ({ deployImportedVm: vi.fn() }));
vi.mock('./deploy/import-vm.js', () => importVmMock);

const sshKeygenMock = vi.hoisted(() => ({
  cleanupEphemeralKeyPair: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./ssh-keygen.js', () => sshKeygenMock);

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);
vi.mock('../repositories/containerHost.js', () => ({
  containerHostRepository: repoMockH(['findUnique']),
}));
vi.mock('../repositories/service.js', () => ({
  serviceRepository: repoMockH(['delete']),
}));

import { containerHostRepository } from '../repositories/containerHost.js';
import { getDeployEngine } from './deploy-engine.js';

const hosts = containerHostRepository as any;

const service: any = { id: 'svc-1', catalogSlug: 'postgres', provisioningMode: null };
const definition: any = { name: 'PostgreSQL', terraform: {} };
const provider: any = { type: 'PROXMOX', credentials: {} };

function makeLogger() {
  return {
    info: vi.fn().mockResolvedValue(undefined),
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
    progress: vi.fn().mockResolvedValue(undefined),
    log: vi.fn().mockResolvedValue(undefined),
  };
}

describe('DeployEngine.deploy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('routes terraform-less definitions to the imported-VM path', async () => {
    await getDeployEngine().deploy(service, { name: 'Imported' } as any, provider, makeLogger());
    expect(importVmMock.deployImportedVm).toHaveBeenCalledWith(
      service,
      { name: 'Imported' },
      provider,
      expect.anything()
    );
    expect(prepareMock.prepareDeployWorkspace).not.toHaveBeenCalled();
  });

  it('container mode validates the host and delegates to deployContainer', async () => {
    const containerService = { ...service, provisioningMode: 'container', containerHostId: 'ch-1' };

    await expect(
      getDeployEngine().deploy(
        { ...service, provisioningMode: 'container', containerHostId: null },
        definition,
        provider,
        makeLogger()
      )
    ).rejects.toThrow(/Container host is required/);

    await expect(
      getDeployEngine().deploy(
        { ...containerService, containerHostId: 'ch-missing' },
        definition,
        provider,
        makeLogger()
      )
    ).rejects.toThrow(/not found/);

    hosts.findUnique.mockResolvedValue({ id: 'ch-1', name: 'host-1', status: 'PROVISIONING' });
    await expect(
      getDeployEngine().deploy(containerService, definition, provider, makeLogger())
    ).rejects.toThrow(/not ready \(PROVISIONING\)/);

    hosts.findUnique.mockResolvedValue({ id: 'ch-1', name: 'host-1', status: 'READY' });
    await getDeployEngine().deploy(containerService, definition, provider, makeLogger());
    expect(containerMock.deployContainer).toHaveBeenCalledWith(
      containerService,
      definition,
      expect.objectContaining({ name: 'host-1' }),
      provider,
      expect.anything(),
      undefined
    );
  });

  it('fails when terraform init fails and still cleans up ephemeral keys', async () => {
    prepareMock.prepareDeployWorkspace.mockResolvedValue({
      workspacePath: '/ws/svc-1',
      ephemeralKeys: new Map([['', { privateKeyPath: '/keys/eph' }]]),
    });
    serviceConfigMock.resolveServiceConfig.mockResolvedValue({
      serviceConfig: {},
      orgSettings: {},
    });
    tfvarsBuilderMock.buildDeployTfVars.mockResolvedValue({ vm_id: 100 });
    runnerMock.init.mockResolvedValue({ success: false, error: 'backend unreachable' });

    await expect(
      getDeployEngine().deploy(service, definition, provider, makeLogger())
    ).rejects.toThrow(/Terraform init failed: backend unreachable/);

    expect(sshKeygenMock.cleanupEphemeralKeyPair).toHaveBeenCalledWith('/keys/eph');
    expect(credentialsMock.collectAndStoreCredentials).not.toHaveBeenCalled();
  });

  it('fails when terraform apply fails', async () => {
    prepareMock.prepareDeployWorkspace.mockResolvedValue({
      workspacePath: '/ws/svc-1',
      ephemeralKeys: new Map([['', { privateKeyPath: '/keys/eph' }]]),
    });
    serviceConfigMock.resolveServiceConfig.mockResolvedValue({
      serviceConfig: {},
      orgSettings: {},
    });
    tfvarsBuilderMock.buildDeployTfVars.mockResolvedValue({});
    runnerMock.init.mockResolvedValue({ success: true });
    runnerMock.apply.mockResolvedValue({ success: false, error: 'quota exceeded' });

    await expect(
      getDeployEngine().deploy(service, definition, provider, makeLogger())
    ).rejects.toThrow(/Terraform apply failed: quota exceeded/);
  });

  it('runs the full deploy pipeline through post-deploy hooks', async () => {
    prepareMock.prepareDeployWorkspace.mockResolvedValue({
      workspacePath: '/ws/svc-1',
      ephemeralKeys: new Map([['db', { privateKeyPath: '/keys/db' }]]),
    });
    serviceConfigMock.resolveServiceConfig.mockResolvedValue({
      serviceConfig: { tier: 'pro' },
      orgSettings: { domain: 'example.com' },
    });
    tfvarsBuilderMock.buildDeployTfVars.mockResolvedValue({ ip_address: '10.0.0.5/24' });
    runnerMock.init.mockResolvedValue({ success: true });
    runnerMock.apply.mockResolvedValue({ success: true });
    runnerMock.getOutput.mockResolvedValue({ ip_address: { value: '10.0.0.5' } });
    outputsMock.recordDeployOutputs.mockResolvedValue({ ipAddress: '10.0.0.5' });
    credentialsMock.collectAndStoreCredentials.mockResolvedValue({ rootPassword: 'pw' });
    postDeployMock.runPostDeployHooks.mockResolvedValue(undefined);

    const logger = makeLogger();
    await getDeployEngine().deploy(service, definition, provider, logger);

    expect(runnerMock.writeTfvars).toHaveBeenCalledWith('/ws/svc-1', { ip_address: '10.0.0.5/24' });
    expect(runnerMock.init).toHaveBeenCalledWith('/ws/svc-1');
    expect(runnerMock.apply).toHaveBeenCalledWith('/ws/svc-1');
    // F-P2-001: provider credentials removed right after apply
    expect(tfMock.cleanupProviderCredentials).toHaveBeenCalledWith('/ws/svc-1');
    expect(outputsMock.recordDeployOutputs).toHaveBeenCalledWith(
      service,
      definition,
      { ip_address: { value: '10.0.0.5' } },
      { ip_address: '10.0.0.5/24' },
      { tier: 'pro' },
      logger
    );
    expect(credentialsMock.collectAndStoreCredentials).toHaveBeenCalled();
    expect(postDeployMock.runPostDeployHooks).toHaveBeenCalledWith(
      service,
      definition,
      provider,
      { ip_address: '10.0.0.5/24' },
      { ip_address: { value: '10.0.0.5' } },
      expect.any(Map),
      '/ws/svc-1',
      '10.0.0.5',
      { tier: 'pro' },
      { rootPassword: 'pw' },
      logger
    );
    expect(logger.info).toHaveBeenCalledWith('Deployment complete');
    expect(logger.progress).toHaveBeenLastCalledWith(100);
    expect(sshKeygenMock.cleanupEphemeralKeyPair).toHaveBeenCalledWith('/keys/db');
  });
});

describe('DeployEngine.destroy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('runs the destroy chain and deletes the service record', async () => {
    destroyModuleMock.destroyTerraformWorkspace.mockResolvedValue(true);

    await getDeployEngine().destroy(service, provider, makeLogger());

    expect(destroyModuleMock.destroyTerraformWorkspace).toHaveBeenCalled();
    // terraform succeeded -> no provider API fallback
    expect(destroyModuleMock.destroyVmsViaProviderApi).toHaveBeenCalledWith(
      service,
      provider,
      expect.anything(),
      true
    );
    expect(destroyModuleMock.cleanupAfterDestroy).toHaveBeenCalled();
    const { serviceRepository } = await import('../repositories/service.js');
    expect((serviceRepository as any).delete).toHaveBeenCalledWith({ where: { id: 'svc-1' } });
  });

  it('removes containers before terraform destroy in container mode', async () => {
    const containerService = {
      ...service,
      provisioningMode: 'container',
      containerHostId: 'ch-1',
    };
    hosts.findUnique.mockResolvedValue({ id: 'ch-1' });
    destroyModuleMock.destroyTerraformWorkspace.mockResolvedValue(true);

    await getDeployEngine().destroy(containerService, provider, makeLogger());

    expect(containerMock.destroyContainer).toHaveBeenCalledWith(
      containerService,
      expect.objectContaining({ id: 'ch-1' }),
      provider,
      expect.anything()
    );
  });
});
