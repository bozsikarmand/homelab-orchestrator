import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HetznerProvider } from './hetzner.js';

const fetchMock = vi.fn();

function jsonRes(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as Response;
}

const SERVER = {
  id: 42,
  name: 'web-1',
  status: 'running',
  server_type: { cores: 4, memory: 8, disk: 160 },
  public_net: { ipv4: { ip: '116.203.1.1' } },
  private_net: [],
};

function router(routes: Array<{ match: RegExp; body: unknown; status?: number }>) {
  fetchMock.mockImplementation((url: string) => {
    const u = String(url);
    for (const r of routes) {
      if (r.match.test(u)) return Promise.resolve(jsonRes(r.status ?? 200, r.body));
    }
    return Promise.resolve(jsonRes(404, 'not found'));
  });
}

const provider = () => new HetznerProvider({ apiToken: 'hz-token' } as any);

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});

afterEach(() => vi.unstubAllGlobals());

describe('HetznerProvider', () => {
  it('requires an apiToken', () => {
    expect(() => new HetznerProvider({} as any)).toThrow(/apiToken/);
  });

  it('sends the bearer token and unwraps responses', async () => {
    router([{ match: /\/servers\?per_page=1$/, body: { servers: [SERVER] } }]);
    const result = await provider().testConnection();
    expect(result.success).toBe(true);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer hz-token');
  });

  it('reports connection failures', async () => {
    fetchMock.mockRejectedValue(new Error('denied'));
    expect((await provider().testConnection()).success).toBe(false);
  });

  it('lists VMs mapped to the common shape', async () => {
    router([{ match: /\/servers(\?.*)?$/, body: { servers: [SERVER] } }]);
    const vms = await provider().listVMs();
    expect(vms[0]).toMatchObject({
      id: '42',
      name: 'web-1',
      status: 'running',
      cpus: 4,
      maxMem: 8 * 1024 ** 3,
      ipAddress: '116.203.1.1',
    });
  });

  it('treats 204 responses as empty results on delete', async () => {
    router([{ match: /\/servers\/42$/, body: null, status: 204 }]);
    await expect(provider().deleteVM('42')).resolves.toBeUndefined();
  });

  it('waits for actions to succeed', async () => {
    router([
      { match: /\/actions\/poweron$/, body: { action: { id: 7 } }, status: 201 },
      { match: /\/actions\/7$/, body: { action: { status: 'success' } } },
    ]);
    await provider().startVM('42');
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/servers/42/actions/poweron');
    expect(init.method).toBe('POST');
  });

  it('surfaces failed actions', async () => {
    router([
      { match: /\/actions\/poweroff$/, body: { action: { id: 8 } }, status: 201 },
      { match: /\/actions\/8$/, body: { action: { status: 'error' } } },
    ]);
    await expect(provider().stopVM('42')).rejects.toThrow();
  });

  it('returns the public IP of a server', async () => {
    router([{ match: /\/servers\/42$/, body: { server: SERVER } }]);
    expect(await provider().getVMIP('42')).toBe('116.203.1.1');
  });
});
