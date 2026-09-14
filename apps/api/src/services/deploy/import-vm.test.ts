import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../providers/registry.js', () => ({
  createProvider: vi.fn(),
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { update: vi.fn().mockResolvedValue({}) },
}));

import { createProvider } from '../../providers/registry.js';
import { serviceRepository } from '../../repositories/service.js';
import { deployImportedVm } from './import-vm.js';

const createProviderMock = createProvider as unknown as ReturnType<typeof vi.fn>;
const updateMock = serviceRepository.update as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  progress: vi.fn().mockResolvedValue(undefined),
  log: vi.fn().mockResolvedValue(undefined),
} as any;

const provider = { type: 'PROXMOX', credentials: { endpoint: 'x' } } as any;
const definition = { name: 'Imported VM' } as any;

function infra(overrides: Record<string, unknown> = {}) {
  return {
    getVM: vi.fn().mockResolvedValue({
      name: 'old-vm',
      status: 'running',
      node: 'pve',
      type: 'qemu',
      config: { cores: 4, memory: 8192, sockets: 1, disks: [] },
    }),
    getVMIP: vi.fn().mockResolvedValue('10.0.0.50'),
    disconnect: vi.fn(),
    ...overrides,
  };
}

function service(config: Record<string, unknown>) {
  return { id: 'svc-1', catalogSlug: 'imported-vm', config } as any;
}

describe('deployImportedVm', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects when the config has no usable vm_id', async () => {
    await expect(deployImportedVm(service({}), definition, provider, logger)).rejects.toThrow(
      /vm_id/
    );
    await expect(
      deployImportedVm(service({ vm_id: 'abc' }), definition, provider, logger)
    ).rejects.toThrow(/vm_id/);
    expect(createProviderMock).not.toHaveBeenCalled();
  });

  it('imports the VM and records it as RUNNING', async () => {
    const i = infra();
    createProviderMock.mockReturnValue(i);
    await deployImportedVm(service({ vm_id: 200 }), definition, provider, logger);

    expect(createProviderMock).toHaveBeenCalledWith('PROXMOX', provider.credentials);
    expect(i.getVM).toHaveBeenCalledWith('200');
    expect(i.getVMIP).toHaveBeenCalledWith('200');
    const data = updateMock.mock.calls[0][0].data;
    expect(data.vmId).toBe(200);
    expect(data.ipAddress).toBe('10.0.0.50');
    expect(data.status).toBe('RUNNING');
    expect(data.outputs.vm_id).toBe(200);
    expect(data.outputs._vmConfig.cores).toBe(4);
  });

  it('prefers the config ip over a provider lookup', async () => {
    const i = infra();
    createProviderMock.mockReturnValue(i);
    await deployImportedVm(
      service({ vm_id: 200, ip_address: '10.0.0.99' }),
      definition,
      provider,
      logger
    );
    expect(i.getVMIP).not.toHaveBeenCalled();
    expect(updateMock.mock.calls[0][0].data.ipAddress).toBe('10.0.0.99');
  });

  it('marks stopped VMs as STOPPED', async () => {
    const i = infra({
      getVM: vi.fn().mockResolvedValue({
        name: 'off',
        status: 'stopped',
        node: 'pve',
        type: 'qemu',
        config: { cores: 1, memory: 512, sockets: 1, disks: [] },
      }),
    });
    createProviderMock.mockReturnValue(i);
    await deployImportedVm(service({ vm_id: 201 }), definition, provider, logger);
    expect(updateMock.mock.calls[0][0].data.status).toBe('STOPPED');
  });

  it('always disconnects the provider, even on failure', async () => {
    const i = infra({ getVM: vi.fn().mockRejectedValue(new Error('pve down')) });
    createProviderMock.mockReturnValue(i);
    await expect(
      deployImportedVm(service({ vm_id: 200 }), definition, provider, logger)
    ).rejects.toThrow('pve down');
    expect(i.disconnect).toHaveBeenCalled();
  });
});
