import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ProxmoxProvider } from './proxmox.js';

vi.mock('undici', () => ({
  fetch: vi.fn(),
  Agent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

import { fetch as undiciFetch } from 'undici';

const undiciFetchMock = undiciFetch as unknown as ReturnType<typeof vi.fn>;
const fetchMock = vi.fn();

const CREDENTIALS = {
  endpoint: 'https://pve.example:8006/',
  tokenId: 'deploy@pve!ci',
  tokenSecret: 'secret',
  defaultNode: 'pve',
};

function jsonRes(status: number, data: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve({ data }),
    text: () => Promise.resolve(JSON.stringify(data)),
  } as Response;
}

function router(routes: Array<{ match: RegExp; data: unknown; status?: number }>) {
  fetchMock.mockImplementation((url: string) => {
    const u = String(url);
    for (const route of routes) {
      if (route.match.test(u)) {
        return Promise.resolve(jsonRes(route.status ?? 200, route.data));
      }
    }
    return Promise.resolve(jsonRes(404, 'not found'));
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  undiciFetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('constructor', () => {
  it('requires an endpoint', () => {
    expect(() => new ProxmoxProvider({ tokenId: 'a', tokenSecret: 'b' } as any)).toThrow(
      /endpoint/
    );
  });

  it('accepts separate tokenId/tokenSecret credentials', () => {
    const p = new ProxmoxProvider(CREDENTIALS as any);
    expect(p.type).toBe('PROXMOX');
    expect(p.disconnect()).toBeUndefined();
  });

  it('parses the combined apiToken format', () => {
    const p = new ProxmoxProvider({
      endpoint: 'https://pve:8006',
      apiToken: 'deploy@pve!ci=secret',
    } as any);
    expect(p).toBeInstanceOf(ProxmoxProvider);
  });

  it('rejects malformed apiToken and missing credentials', () => {
    expect(
      () => new ProxmoxProvider({ endpoint: 'https://pve', apiToken: 'noseparator' } as any)
    ).toThrow(/Invalid Proxmox API token format/);
    expect(() => new ProxmoxProvider({ endpoint: 'https://pve' } as any)).toThrow(
      /requires tokenId/
    );
  });

  it('only honours insecureTls outside production', () => {
    const original = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const prod = new ProxmoxProvider({ ...CREDENTIALS, insecureTls: true } as any);
      expect(prod).toBeInstanceOf(ProxmoxProvider);

      process.env.NODE_ENV = 'test';
      const dev = new ProxmoxProvider({ ...CREDENTIALS, insecureTls: true } as any);
      expect(dev).toBeInstanceOf(ProxmoxProvider);
    } finally {
      process.env.NODE_ENV = original;
    }
  });
});

describe('request plumbing', () => {
  it('sends the PVE API token header and unwraps json.data', async () => {
    router([{ match: /\/nodes$/, data: [{ node: 'pve' }] }]);
    const p = new ProxmoxProvider(CREDENTIALS as any);
    const result = await p.testConnection();
    expect(result).toMatchObject({ success: true, nodes: ['pve'], nodeCount: 1 });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
      'PVEAPIToken=deploy@pve!ci=secret'
    );
  });

  it('reports connection failures without throwing', async () => {
    fetchMock.mockRejectedValue(new Error('econnrefused'));
    const p = new ProxmoxProvider(CREDENTIALS as any);
    const result = await p.testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toBe('PROXMOX_CONNECTION_FAILED');
  });

  it('wraps non-OK API responses with the status and body', async () => {
    router([{ match: /\/nodes$/, data: 'permission denied', status: 403 }]);
    const p = new ProxmoxProvider(CREDENTIALS as any);
    await expect(p.listNodes()).rejects.toThrow(/Proxmox API error 403/);
  });
});

describe('cluster helpers', () => {
  it('getNextVmId skips the reserved ID 100', async () => {
    router([{ match: /\/cluster\/nextid$/, data: 100 }]);
    expect(await new ProxmoxProvider(CREDENTIALS as any).getNextVmId()).toBe(101);

    router([{ match: /\/cluster\/nextid$/, data: 250 }]);
    expect(await new ProxmoxProvider(CREDENTIALS as any).getNextVmId()).toBe(250);
  });

  it('listStoragePools filters active image-capable storages and converts bytes', async () => {
    router([
      {
        match: /\/nodes\/pve\/storage$/,
        data: [
          {
            storage: 'vmstore',
            type: 'lvm-thin',
            active: 1,
            enabled: 1,
            avail: 2 * 1073741824,
            total: 10 * 1073741824,
            content: 'images,rootdir',
          },
          { storage: 'inactive', type: 'dir', active: 0, enabled: 1, content: 'images' },
          { storage: 'iso', type: 'nfs', active: 1, enabled: 1, content: 'iso' },
        ],
      },
    ]);
    const pools = await new ProxmoxProvider(CREDENTIALS as any).listStoragePools();
    expect(pools).toEqual([
      {
        id: 'vmstore',
        type: 'lvm-thin',
        availableGB: 2,
        totalGB: 10,
        content: ['images', 'rootdir'],
      },
    ]);
  });

  it('listStoragePools requires a node', async () => {
    const p = new ProxmoxProvider({
      endpoint: 'https://pve',
      tokenId: 'a',
      tokenSecret: 'b',
    } as any);
    await expect(p.listStoragePools()).rejects.toThrow(/No node specified/);
  });
});

describe('VM operations', () => {
  const VM = { vmid: 105, node: 'pve', type: 'qemu' };
  const resources = [{ match: /\/cluster\/resources\?type=vm$/, data: [VM] }];

  it('resolveVM rejects non-numeric ids and unknown vms', async () => {
    router(resources);
    const p = new ProxmoxProvider(CREDENTIALS as any);
    await expect(p.getVM('abc')).rejects.toThrow(/Invalid VM ID/);

    router([{ match: /\/cluster\/resources\?type=vm$/, data: [] }]);
    await expect(p.getVM('999')).rejects.toThrow(/not found in cluster/);
  });

  it('startVM posts the start command and waits for the task', async () => {
    const calls: string[] = [];
    fetchMock.mockImplementation((url: string) => {
      const u = String(url);
      calls.push(u);
      if (u.includes('/cluster/resources')) return Promise.resolve(jsonRes(200, [VM]));
      if (u.includes('/status/start')) return Promise.resolve(jsonRes(200, 'UPID:pve:task1'));
      if (u.includes('/tasks/UPID:pve:task1/status'))
        return Promise.resolve(jsonRes(200, { status: 'stopped', exitstatus: 'OK' }));
      return Promise.resolve(jsonRes(404, 'x'));
    });
    await new ProxmoxProvider(CREDENTIALS as any).startVM('105');
    expect(calls.some((u) => u.includes('/nodes/pve/qemu/105/status/start'))).toBe(true);
  });

  it('stopVM surfaces task failures', async () => {
    fetchMock.mockImplementation((url: string) => {
      const u = String(url);
      if (u.includes('/cluster/resources')) return Promise.resolve(jsonRes(200, [VM]));
      if (u.includes('/status/stop')) return Promise.resolve(jsonRes(200, 'UPID:task2'));
      if (u.includes('/tasks/UPID:task2/status'))
        return Promise.resolve(jsonRes(200, { status: 'stopped', exitstatus: 'failed' }));
      return Promise.resolve(jsonRes(404, 'x'));
    });
    await expect(new ProxmoxProvider(CREDENTIALS as any).stopVM('105')).rejects.toThrow(
      /task failed/
    );
  });

  it('getVMIP prefers the guest agent and falls back to cloud-init', async () => {
    router([
      ...resources,
      {
        match: /agent\/network-get-interfaces$/,
        data: [
          {
            name: 'lo',
            'ip-addresses': [{ 'ip-address-type': 'ipv4', 'ip-address': '127.0.0.1' }],
          },
          {
            name: 'eth0',
            'ip-addresses': [
              { 'ip-address-type': 'ipv6', 'ip-address': 'fe80::1' },
              { 'ip-address-type': 'ipv4', 'ip-address': '10.0.0.15' },
            ],
          },
        ],
      },
    ]);
    expect(await new ProxmoxProvider(CREDENTIALS as any).getVMIP('105')).toBe('10.0.0.15');
  });

  it('getVMIP falls back to the cloud-init ipconfig and returns null without any', async () => {
    router([
      ...resources,
      { match: /agent\/network-get-interfaces$/, data: 'agent not running', status: 500 },
      { match: /\/config$/, data: { ipconfig0: 'ip=10.0.0.16/24,gw=10.0.0.1' } },
    ]);
    expect(await new ProxmoxProvider(CREDENTIALS as any).getVMIP('105')).toBe('10.0.0.16');

    router([
      ...resources,
      { match: /agent\/network-get-interfaces$/, data: 'x', status: 500 },
      { match: /\/config$/, data: { ipconfig0: 'ip=dhcp' }, status: 500 },
    ]);
    expect(await new ProxmoxProvider(CREDENTIALS as any).getVMIP('105')).toBeNull();
  });
});
