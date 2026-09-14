import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DigitalOceanProvider } from './digitalocean.js';

const fetchMock = vi.fn();

function jsonRes(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as Response;
}

const DROPLET = {
  id: 99,
  name: 'app-1',
  status: 'active',
  vcpus: 2,
  memory: 4096,
  disk: 80,
  networks: { v4: [{ ip_address: '64.225.1.1', type: 'public' }] },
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

const provider = () => new DigitalOceanProvider({ apiToken: 'do-token' } as any);

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});

afterEach(() => vi.unstubAllGlobals());

describe('DigitalOceanProvider', () => {
  it('requires an apiToken', () => {
    expect(() => new DigitalOceanProvider({} as any)).toThrow(/apiToken/);
  });

  it('connects via the account endpoint with the bearer token', async () => {
    router([
      {
        match: /\/account$/,
        body: { account: { email: 'ops@x.dev', status: 'active' } },
      },
    ]);
    const result = await provider().testConnection();
    expect(result.success).toBe(true);
    expect(result.message).toContain('ops@x.dev');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer do-token');
  });

  it('maps droplets and picks the public IPv4 address', async () => {
    router([{ match: /\/droplets(\?.*)?$/, body: { droplets: [DROPLET] } }]);
    const vms = await provider().listVMs();
    expect(vms[0]).toMatchObject({ id: '99', name: 'app-1', status: 'running' });
  });

  it('issues typed actions and waits for completion', async () => {
    router([
      { match: /\/droplets\/99\/actions$/, body: { action: { id: 5 } }, status: 201 },
      { match: /\/actions\/5$/, body: { action: { status: 'completed' } } },
    ]);
    await provider().startVM('99');
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ type: 'power_on' });
  });

  it('rejects non-OK responses with the API error', async () => {
    router([{ match: /\/droplets\/99$/, body: 'unauthorized', status: 401 }]);
    await expect(provider().getVMIP('99')).rejects.toThrow(/DigitalOcean API error 401/);
  });

  it('returns the public IPv4 from the networks payload', async () => {
    router([{ match: /\/droplets\/99$/, body: { droplet: DROPLET } }]);
    expect(await provider().getVMIP('99')).toBe('64.225.1.1');
  });
});
