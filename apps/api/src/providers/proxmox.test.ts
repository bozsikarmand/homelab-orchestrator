import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ProxmoxProvider } from './proxmox.js';

const fetchMock = vi.fn();

function dataResponse(data: unknown, status = 200): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ data }),
    text: async () => (typeof data === 'string' ? data : JSON.stringify(data)),
  };
}

/** Route fetch responses by URL substring; last match wins as fallback. */
function primeRoutes(routes: Array<[string, unknown]>) {
  fetchMock.mockImplementation(async (url: string) => {
    for (const [match, data] of routes) {
      if (url.includes(match)) return dataResponse(data);
    }
    return dataResponse(null, 404);
  });
}

const QEMU_RESOURCE = {
  vmid: 100,
  node: 'pve',
  type: 'qemu',
  name: 'web',
  status: 'running',
  cpus: 4,
  maxmem: 8589934592,
  mem: 4294967296,
  maxdisk: 107374182400,
  disk: 21474836480,
  uptime: 12345,
};

describe('ProxmoxProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function provider(): ProxmoxProvider {
    return new ProxmoxProvider({
      endpoint: 'https://pve:8006/',
      tokenId: 'root@pam!deploy',
      tokenSecret: 'secret',
    } as any);
  }

  it('validates credentials at construction', () => {
    expect(() => new ProxmoxProvider({} as any)).toThrow(/requires endpoint/);
    expect(
      () => new ProxmoxProvider({ endpoint: 'https://pve:8006', apiToken: 'noequals' } as any)
    ).toThrow(/Invalid Proxmox API token format/);
    expect(() => new ProxmoxProvider({ endpoint: 'https://pve:8006' } as any)).toThrow(
      /requires tokenId/
    );

    const combined = new ProxmoxProvider({
      endpoint: 'https://pve:8006',
      apiToken: 'root@pam!ci=abc123',
    } as any);
    expect(combined).toBeDefined();
  });

  it('sends token auth headers and surfaces API errors', async () => {
    fetchMock.mockResolvedValue(dataResponse([{ node: 'pve', status: 'online' }]));
    const result = await provider().testConnection();
    expect(result).toEqual(
      expect.objectContaining({ success: true, nodes: ['pve'], nodeCount: 1 })
    );
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
      'PVEAPIToken=root@pam!deploy=secret'
    );

    fetchMock.mockResolvedValue(dataResponse('boom', 500));
    const failed = await provider().testConnection();
    expect(failed.success).toBe(false);
    expect(failed.message).toBe('PROXMOX_CONNECTION_FAILED');
  });

  it('reserves VM ID 100 by convention', async () => {
    fetchMock.mockResolvedValueOnce(dataResponse(100)).mockResolvedValueOnce(dataResponse(105));
    await expect(provider().getNextVmId()).resolves.toBe(101);
    await expect(provider().getNextVmId()).resolves.toBe(105);
  });

  it('lists only active image-capable storage pools', async () => {
    fetchMock.mockResolvedValue(
      dataResponse([
        {
          storage: 'local-lvm',
          type: 'lvm-thin',
          active: 1,
          enabled: 1,
          avail: 214748364800,
          total: 429496729600,
          content: 'images,rootdir',
        },
        { storage: 'iso', type: 'dir', active: 1, enabled: 1, content: 'iso' },
        { storage: 'offsite', type: 'nfs', active: 0, enabled: 1, content: 'images' },
      ])
    );

    const pools = await provider().listStoragePools('pve');
    expect(pools).toHaveLength(1);
    expect(pools[0]).toEqual(
      expect.objectContaining({ id: 'local-lvm', availableGB: 200, totalGB: 400 })
    );

    await expect(
      new ProxmoxProvider({ endpoint: 'x', apiToken: 'a=b' } as any).listStoragePools()
    ).rejects.toThrow(/No node/);
  });

  it('maps nodes and node stats', async () => {
    fetchMock.mockResolvedValueOnce(
      dataResponse([
        {
          node: 'pve',
          status: 'online',
          cpu: 0.5,
          maxcpu: 8,
          mem: 4,
          maxmem: 16,
          disk: 10,
          maxdisk: 100,
          uptime: 99,
        },
      ])
    );
    const nodes = await provider().listNodes();
    expect(nodes[0]).toEqual(
      expect.objectContaining({ id: 'pve', cpu: 0.5, maxCpu: 8, maxMem: 16 })
    );

    fetchMock.mockResolvedValueOnce(
      dataResponse({
        cpu: 0.25,
        cpuinfo: { cpus: 16 },
        memory: { used: 8, total: 32 },
        rootfs: { used: 20, total: 200 },
        uptime: 5,
      })
    );
    const stats = await provider().getNodeStats('pve');
    expect(stats).toEqual({
      cpu: 0.25,
      maxCpu: 16,
      mem: 8,
      maxMem: 32,
      disk: 20,
      maxDisk: 200,
      uptime: 5,
    });
  });

  it('lists VMs cluster-wide and per node', async () => {
    fetchMock.mockResolvedValueOnce(
      dataResponse([QEMU_RESOURCE, { ...QEMU_RESOURCE, vmid: 101, type: 'lxc' }])
    );
    const cluster = await provider().listVMs();
    expect(cluster.map((v) => v.id)).toEqual(['100', '101']);

    fetchMock.mockResolvedValueOnce(dataResponse([])).mockResolvedValueOnce(dataResponse([]));
    await expect(provider().listVMs('pve')).resolves.toEqual([]);
  });

  it('fetches VM details through cluster resolution', async () => {
    primeRoutes([
      ['/cluster/resources?type=vm', [QEMU_RESOURCE]],
      ['/status/current', { ...QEMU_RESOURCE, name: 'web', status: 'running' }],
      ['/config', { cores: 4, memory: 8192, scsi0: 'local-lvm:32' }],
    ]);

    const vm = await provider().getVM('100');
    expect(vm.id).toBe('100');
    expect(vm.config).toEqual(expect.objectContaining({ cores: 4, memory: 8192 }));
  });

  it('starts VMs and waits for the task', async () => {
    primeRoutes([
      ['/cluster/resources?type=vm', [QEMU_RESOURCE]],
      ['/status/start', 'UPID:pve:0001'],
      ['/tasks/UPID:pve:0001/status', { status: 'stopped', exitstatus: 'OK' }],
    ]);

    await provider().startVM('100');
    expect(fetchMock.mock.calls.map((c) => c[0]).join(' ')).toContain('/status/start');

    primeRoutes([
      ['/cluster/resources?type=vm', [QEMU_RESOURCE]],
      ['/status/reboot', 'UPID:reboot'],
      ['/tasks/UPID:reboot/status', { status: 'stopped', exitstatus: 'FAILED: config error' }],
    ]);
    await expect(provider().rebootVM('100')).rejects.toThrow(/FAILED/);
  });

  it('stops a running VM before deleting it', async () => {
    primeRoutes([
      ['/cluster/resources?type=vm', [QEMU_RESOURCE]],
      ['/status/current', { status: 'running' }],
      ['/status/stop', 'UPID:stop'],
      ['/tasks/UPID:stop/status', { status: 'stopped', exitstatus: 'OK' }],
      // DELETE /nodes/pve/qemu/100 matches both '/qemu/100' and nothing else
      ['/nodes/pve/qemu/100', 'UPID:delete'],
      ['/tasks/UPID:delete/status', { status: 'stopped', exitstatus: 'OK' }],
    ]);

    await provider().deleteVM('100');
    const urls = fetchMock.mock.calls.map((c) => c[0]).join(' ');
    expect(urls).toContain('/status/stop');
    expect(urls).toMatch(/DELETE|qemu\/100/);
  });

  it('resolves VM IPs from the guest agent first', async () => {
    primeRoutes([
      ['/cluster/resources?type=vm', [QEMU_RESOURCE]],
      [
        '/agent/network-get-interfaces',
        [
          {
            name: 'eth0',
            'ip-addresses': [
              { 'ip-address': '10.0.0.5', 'ip-address-type': 'ipv4' },
              { 'ip-address': 'fe80::1', 'ip-address-type': 'ipv6' },
            ],
          },
        ],
      ],
    ]);
    await expect(provider().getVMIP('100')).resolves.toBe('10.0.0.5');

    // fallback to ipconfig in the VM config when the agent is unavailable
    primeRoutes([
      ['/cluster/resources?type=vm', [QEMU_RESOURCE]],
      ['/agent/network-get-interfaces', null],
      ['/config', { ipconfig0: 'ip=10.0.0.9/24,gw=10.0.0.1' }],
    ]);
    await expect(provider().getVMIP('100')).resolves.toBe('10.0.0.9');
  });

  it('manages snapshots', async () => {
    primeRoutes([
      ['/cluster/resources?type=vm', [QEMU_RESOURCE]],
      [
        '/snapshot',
        [{ name: 'snap1', description: 'before upgrade', snaptime: 1700000000, vmstate: 1 }],
      ],
    ]);
    const snapshots = await provider().listSnapshots('100');
    expect(sSnapshots(snapshots)).toBe('snap1');

    function sSnapshots(list: Array<{ name: string }>): string {
      return list[0].name;
    }

    primeRoutes([
      ['/cluster/resources?type=vm', [QEMU_RESOURCE]],
      ['/snapshot', 'UPID:snap'],
      ['/tasks/UPID:snap/status', { status: 'stopped', exitstatus: 'OK' }],
    ]);
    await provider().createSnapshot('100', 'backup-x', ' Automated backup ');
  });

  it('throws for unknown VMs', async () => {
    fetchMock.mockResolvedValue(dataResponse([]));
    await expect(provider().startVM('999')).rejects.toThrow(/not found/);
    await expect(provider().startVM('abc')).rejects.toThrow(/Invalid VM ID/);
  });
});
