import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../config.js', () => ({
  getConfigService: vi.fn(),
}));

vi.mock('../cloudflare.js', () => ({
  CloudflareClient: vi.fn(),
  getCloudflareConfigForOrg: vi.fn(),
  getCloudflareTokenForOrg: vi.fn(),
}));

vi.mock('./ssh.js', () => ({
  sshExec: vi.fn().mockResolvedValue({ stdout: 'cloudflared installed', stderr: '' }),
}));

vi.mock('./utils.js', () => ({
  getServicePort: vi.fn().mockReturnValue(8080),
}));

import { getConfigService } from '../config.js';
import {
  CloudflareClient,
  getCloudflareConfigForOrg,
  getCloudflareTokenForOrg,
} from '../cloudflare.js';
import { sshExec } from './ssh.js';
import { getServicePort } from './utils.js';
import { configureServiceDns, installCloudflared, cleanupServiceDns } from './cloudflare.js';

const getConfigServiceMock = getConfigService as unknown as ReturnType<typeof vi.fn>;
const getCfConfigMock = getCloudflareConfigForOrg as unknown as ReturnType<typeof vi.fn>;
const getCfTokenMock = getCloudflareTokenForOrg as unknown as ReturnType<typeof vi.fn>;
const ClientMock = CloudflareClient as unknown as ReturnType<typeof vi.fn>;
const sshExecMock = sshExec as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  debug: vi.fn().mockResolvedValue(undefined),
  progress: vi.fn().mockResolvedValue(undefined),
  log: vi.fn().mockResolvedValue(undefined),
} as any;

const cfConfig = {
  zoneId: 'zone-1',
  tunnelId: 'tunnel-1',
  accountId: 'acc-1',
  tunnelName: 'homelab',
};

function client(overrides: Record<string, unknown> = {}) {
  return {
    createCnameDnsRecord: vi.fn().mockResolvedValue(undefined),
    getTunnelConfig: vi.fn().mockResolvedValue({ ingress: [] }),
    addIngressRule: vi.fn().mockResolvedValue(true),
    getTunnelToken: vi.fn().mockResolvedValue('tunnel-token'),
    listDnsRecords: vi.fn().mockResolvedValue([]),
    deleteDnsRecord: vi.fn().mockResolvedValue(undefined),
    removeIngressRule: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

function service(overrides: Record<string, unknown> = {}) {
  return { id: 'svc-1', orgId: 'org-1', catalogSlug: 'openbao', config: {}, ...overrides } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  getCfConfigMock.mockResolvedValue(cfConfig);
  getCfTokenMock.mockResolvedValue('cf-token');
  getConfigServiceMock.mockReturnValue({ getOrgDomain: vi.fn().mockResolvedValue('armands.dev') });
});

describe('configureServiceDns', () => {
  it('does nothing when the org has no cloudflare config', async () => {
    getCfConfigMock.mockResolvedValue(null);
    const c = client();
    ClientMock.mockImplementation(function () {
      return c;
    });
    await configureServiceDns(service(), { slug: 'openbao' } as any, '10.0.0.5', logger);
    expect(c.createCnameDnsRecord).not.toHaveBeenCalled();
  });

  it('creates the CNAME and the tunnel ingress rule', async () => {
    const c = client();
    ClientMock.mockImplementation(function () {
      return c;
    });
    await configureServiceDns(service(), { slug: 'openbao' } as any, '10.0.0.5', logger);
    expect(c.createCnameDnsRecord).toHaveBeenCalledWith(
      'zone-1',
      'openbao.armands.dev',
      'tunnel-1'
    );
    expect(c.addIngressRule).toHaveBeenCalledWith(
      'acc-1',
      'tunnel-1',
      'openbao.armands.dev',
      'http://10.0.0.5:8080'
    );
  });

  it('honours a custom hostname and a port override', async () => {
    const c = client();
    ClientMock.mockImplementation(function () {
      return c;
    });
    await configureServiceDns(
      service({ config: { hostname: 'bao.custom.dev' } }),
      { slug: 'openbao' } as any,
      '10.0.0.5',
      logger,
      8200
    );
    expect(c.addIngressRule).toHaveBeenCalledWith(
      'acc-1',
      'tunnel-1',
      'bao.custom.dev',
      'http://10.0.0.5:8200'
    );
    expect(getServicePort).not.toHaveBeenCalled();
  });

  it('tolerates an already-existing CNAME record', async () => {
    const c = client({
      createCnameDnsRecord: vi.fn().mockRejectedValue(new Error('record already exists')),
    });
    ClientMock.mockImplementation(function () {
      return c;
    });
    await configureServiceDns(service(), { slug: 'openbao' } as any, '10.0.0.5', logger);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('already exists'));
    expect(c.addIngressRule).toHaveBeenCalled();
  });

  it('skips ingress rules when a wildcard already covers the domain', async () => {
    const c = client({
      getTunnelConfig: vi.fn().mockResolvedValue({ ingress: [{ hostname: '*.armands.dev' }] }),
    });
    ClientMock.mockImplementation(function () {
      return c;
    });
    await configureServiceDns(service(), { slug: 'openbao' } as any, '10.0.0.5', logger);
    expect(c.addIngressRule).not.toHaveBeenCalled();
  });

  it('adds the grafana extra hostname for prometheus', async () => {
    const c = client();
    ClientMock.mockImplementation(function () {
      return c;
    });
    await configureServiceDns(
      service({ catalogSlug: 'prometheus' }),
      { slug: 'prometheus' } as any,
      '10.0.0.9',
      logger
    );
    expect(c.createCnameDnsRecord).toHaveBeenCalledWith(
      'zone-1',
      'grafana.armands.dev',
      'tunnel-1'
    );
    expect(c.addIngressRule).toHaveBeenCalledWith(
      'acc-1',
      'tunnel-1',
      'grafana.armands.dev',
      'http://10.0.0.9:3000'
    );
  });

  it('adds the apex-admin and apex-ws extra hostnames for apex', async () => {
    const c = client();
    ClientMock.mockImplementation(function () {
      return c;
    });
    await configureServiceDns(
      service({ catalogSlug: 'apex' }),
      { slug: 'apex' } as any,
      '10.0.0.10',
      logger
    );
    for (const host of ['apex-admin.armands.dev', 'apex-ws.armands.dev']) {
      expect(c.createCnameDnsRecord).toHaveBeenCalledWith('zone-1', host, 'tunnel-1');
      expect(c.addIngressRule).toHaveBeenCalledWith(
        'acc-1',
        'tunnel-1',
        host,
        'http://10.0.0.10:8080'
      );
    }
  });
});

describe('installCloudflared', () => {
  it('returns early without tunnel config or token', async () => {
    getCfConfigMock.mockResolvedValue(null);
    await installCloudflared([], '10.0.0.5', logger, 'org-1');
    expect(sshExecMock).not.toHaveBeenCalled();

    getCfConfigMock.mockResolvedValue(cfConfig);
    getCfTokenMock.mockResolvedValue(null);
    await installCloudflared([], '10.0.0.5', logger, 'org-1');
    expect(sshExecMock).not.toHaveBeenCalled();
  });

  it('installs, verifies, registers and starts the tunnel service', async () => {
    const c = client();
    ClientMock.mockImplementation(function () {
      return c;
    });
    await installCloudflared(['-o', 'x'], '10.0.0.5', logger, 'org-1');
    expect(c.getTunnelToken).toHaveBeenCalledWith('acc-1', 'tunnel-1');
    const commands = sshExecMock.mock.calls.map((call) => call[2]);
    expect(commands[0]).toContain('cloudflared-linux-amd64');
    expect(commands[1]).toContain('--version');
    expect(commands[2]).toContain('service install tunnel-token');
    expect(commands[3]).toContain('systemctl');
  });
});

describe('cleanupServiceDns', () => {
  it('warns and returns when the cloudflare config is incomplete', async () => {
    getCfConfigMock.mockResolvedValue({ zoneId: null, accountId: 'acc-1' });
    await cleanupServiceDns(service(), logger);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('missing zoneId or accountId')
    );
  });

  it('warns when the API token is missing', async () => {
    getCfTokenMock.mockResolvedValue(null);
    await cleanupServiceDns(service(), logger);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('token not set'));
  });

  it('warns when the org domain is unset', async () => {
    getConfigServiceMock.mockReturnValue({ getOrgDomain: vi.fn().mockResolvedValue(null) });
    await cleanupServiceDns(service(), logger);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('org domain not set'));
  });

  it('deletes matching DNS records and ingress rules, including slug extras', async () => {
    const c = client({
      listDnsRecords: vi.fn().mockResolvedValue([
        { id: 'r-1', name: 'apex.armands.dev' },
        { id: 'r-2', name: 'apex-admin.armands.dev' },
        { id: 'r-3', name: 'unrelated.armands.dev' },
      ]),
    });
    ClientMock.mockImplementation(function () {
      return c;
    });
    await cleanupServiceDns(service({ catalogSlug: 'apex', config: {} }), logger);
    expect(c.deleteDnsRecord).toHaveBeenCalledTimes(2);
    expect(c.deleteDnsRecord).toHaveBeenCalledWith('zone-1', 'r-1');
    expect(c.deleteDnsRecord).toHaveBeenCalledWith('zone-1', 'r-2');
    expect(c.removeIngressRule).toHaveBeenCalledWith('acc-1', 'tunnel-1', 'apex.armands.dev');
    expect(c.removeIngressRule).toHaveBeenCalledWith('acc-1', 'tunnel-1', 'apex-ws.armands.dev');
    expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('not found'));
  });

  it('continues with an empty record list when listing fails', async () => {
    const c = client({
      listDnsRecords: vi.fn().mockRejectedValue(new Error('cf api down')),
    });
    ClientMock.mockImplementation(function () {
      return c;
    });
    await cleanupServiceDns(service(), logger);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('cf api down'));
    expect(c.removeIngressRule).toHaveBeenCalled();
  });
});
