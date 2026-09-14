import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { update: vi.fn().mockResolvedValue({}) },
}));

vi.mock('../../repositories/containerHost.js', () => ({
  containerHostRepository: { upsert: vi.fn().mockResolvedValue({}) },
}));

import { serviceRepository } from '../../repositories/service.js';
import { containerHostRepository } from '../../repositories/containerHost.js';
import { recordDeployOutputs } from './outputs.js';

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
} as any;

function service(overrides: Record<string, unknown> = {}) {
  return {
    id: 'svc-1',
    orgId: 'org-1',
    serverId: 'server-1',
    name: 'test-service',
    catalogSlug: 'openbao',
    ...overrides,
  } as any;
}

const definition = { slug: 'openbao', name: 'OpenBao' } as any;

describe('recordDeployOutputs', () => {
  beforeEach(() => vi.clearAllMocks());

  it('prefers vm_ip over the other address outputs', async () => {
    const { ipAddress } = await recordDeployOutputs(
      service(),
      definition,
      { vm_ip: '10.0.0.5', ip_address: '10.0.0.6', web_vm_ip: '10.0.0.7' },
      {},
      {},
      logger
    );
    expect(ipAddress).toBe('10.0.0.5');
  });

  it('unwraps the terraform object form { value: ... }', async () => {
    const { ipAddress } = await recordDeployOutputs(
      service(),
      definition,
      { vm_ip: { value: '10.0.0.8' } },
      {},
      {},
      logger
    );
    expect(ipAddress).toBe('10.0.0.8');
  });

  it('falls back through ip_address, public_ip and web_vm_ip', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ip_address: '10.0.0.9' }, '10.0.0.9'],
      [{ public_ip: { value: '10.0.0.10' } }, '10.0.0.10'],
      [{ web_vm_ip: '10.0.0.11' }, '10.0.0.11'],
    ];
    for (const [outputs, expected] of cases) {
      const { ipAddress } = await recordDeployOutputs(
        service(),
        definition,
        outputs,
        {},
        {},
        logger
      );
      expect(ipAddress).toBe(expected);
    }
  });

  it('strips the CIDR suffix from addresses', async () => {
    const { ipAddress } = await recordDeployOutputs(
      service(),
      definition,
      { vm_ip: '10.0.0.12/24' },
      {},
      {},
      logger
    );
    expect(ipAddress).toBe('10.0.0.12');
  });

  it('yields null when no address output exists', async () => {
    const { ipAddress } = await recordDeployOutputs(service(), definition, {}, {}, {}, logger);
    expect(ipAddress).toBeNull();
  });

  it('persists outputs and the parsed vm id on the service record', async () => {
    await recordDeployOutputs(
      service(),
      definition,
      { vm_ip: '10.0.0.5', vm_id: { value: 106 } },
      {},
      {},
      logger
    );
    expect(serviceRepository.update).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: {
        outputs: { vm_ip: '10.0.0.5', vm_id: { value: 106 } },
        ipAddress: '10.0.0.5',
        vmId: 106,
      },
    });
  });

  it('skips vmId when the output is missing or not a number', async () => {
    for (const vm_id of [undefined, 'abc', null]) {
      vi.clearAllMocks();
      await recordDeployOutputs(
        service(),
        definition,
        { vm_ip: '10.0.0.5', vm_id },
        {},
        {},
        logger
      );
      const data = (serviceRepository.update as any).mock.calls[0][0].data;
      expect(data.vmId).toBeUndefined();
    }
  });

  it('accepts a plain numeric vm_id output', async () => {
    await recordDeployOutputs(service(), definition, { vm_id: 107 }, {}, {}, logger);
    const data = (serviceRepository.update as any).mock.calls[0][0].data;
    expect(data.vmId).toBe(107);
  });

  describe('container host registration', () => {
    const hostDef = { slug: 'container-host', name: 'Container Host' } as any;

    it('registers the container host with tfvars port ranges', async () => {
      await recordDeployOutputs(
        service({ name: 'host-a' }),
        hostDef,
        { vm_ip: '10.0.0.20' },
        { port_range_start: 21000, port_range_end: 21999 },
        {},
        logger
      );
      expect(containerHostRepository.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { serverId: 'server-1' },
          create: expect.objectContaining({
            orgId: 'org-1',
            name: 'host-a',
            ipAddress: '10.0.0.20',
            portRangeStart: 21000,
            portRangeEnd: 21999,
            status: 'READY',
          }),
        })
      );
    });

    it('falls back to config then defaults for the port ranges', async () => {
      await recordDeployOutputs(
        service(),
        hostDef,
        { vm_ip: '10.0.0.21' },
        {},
        { port_range_start: 22000, port_range_end: 22999 },
        logger
      );
      const arg = (containerHostRepository.upsert as any).mock.calls[0][0];
      expect(arg.create.portRangeStart).toBe(22000);
      expect(arg.create.portRangeEnd).toBe(22999);
    });

    it('uses the 20000-29999 defaults when nothing is configured', async () => {
      await recordDeployOutputs(service(), hostDef, { vm_ip: '10.0.0.22' }, {}, {}, logger);
      const arg = (containerHostRepository.upsert as any).mock.calls[0][0];
      expect(arg.create.portRangeStart).toBe(20000);
      expect(arg.create.portRangeEnd).toBe(29999);
    });

    it('does not register for other services or without an IP', async () => {
      await recordDeployOutputs(service(), definition, { vm_ip: '10.0.0.23' }, {}, {}, logger);
      await recordDeployOutputs(service(), hostDef, {}, {}, {}, logger);
      expect(containerHostRepository.upsert).not.toHaveBeenCalled();
    });
  });
});
