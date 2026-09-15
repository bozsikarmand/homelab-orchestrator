import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findMany']),
}));

vi.mock('../services/config.js', () => ({
  getConfigService: vi.fn(() => ({
    getOrgDomain: vi.fn().mockResolvedValue('example.com'),
    getOrgSettings: vi.fn(),
    getOrgSetting: vi.fn(),
    setOrgSetting: vi.fn(),
    setOrgSettings: vi.fn(),
  })),
  encryptAsync: vi.fn(),
  decryptAsync: vi.fn(),
  ConfigService: class {},
}));

vi.mock('../services/catalog.js', () => ({
  getServiceDefinition: vi.fn(),
}));

import { serviceRepository } from '../repositories/service.js';
import { getServiceDefinition } from '../services/catalog.js';
import { traefikRouter } from './traefik.js';

const services = serviceRepository as any;
const getDef = getServiceDefinition as unknown as ReturnType<typeof vi.fn>;

let app: express.Express;
let originalSecret: string | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  originalSecret = process.env.TRAEFIK_PROVIDER_SECRET;
  delete process.env.TRAEFIK_PROVIDER_SECRET;
  services.findMany.mockResolvedValue([]);
  app = express();
  app.use('/traefik', traefikRouter);
});

afterEach(() => {
  if (originalSecret === undefined) delete process.env.TRAEFIK_PROVIDER_SECRET;
  else process.env.TRAEFIK_PROVIDER_SECRET = originalSecret;
});

function svc(overrides: Record<string, unknown>) {
  return {
    id: 'svc-1234abcd',
    orgId: 'org-1',
    catalogSlug: 'app',
    name: 'svc',
    ipAddress: '10.0.0.5',
    outputs: {},
    config: {},
    provisioningMode: null,
    hostPort: null,
    ...overrides,
  };
}

describe('traefik provider config endpoint', () => {
  it('enforces the provider bearer secret when configured', async () => {
    process.env.TRAEFIK_PROVIDER_SECRET = 'provider-secret';

    expect((await request(app).get('/traefik/config')).status).toBe(403);
    expect(
      (await request(app).get('/traefik/config').set('Authorization', 'Bearer provider-secret'))
        .status
    ).toBe(200);
  });

  it('routes the Traefik dashboard to api@internal with a custom hostname', async () => {
    services.findMany.mockResolvedValue([
      svc({ catalogSlug: 'traefik', config: { hostname: 'dash.example.com' } }),
    ]);

    const res = await request(app).get('/traefik/config');

    expect(res.status).toBe(200);
    expect(res.body.http.routers['svc-traefik']).toEqual(
      expect.objectContaining({
        rule: 'Host(`dash.example.com`)',
        service: 'api@internal',
        entryPoints: ['websecure'],
      })
    );
  });

  it('derives default hostnames from the org domain', async () => {
    services.findMany.mockResolvedValue([svc({ catalogSlug: 'grafana' })]);

    const res = await request(app).get('/traefik/config');

    expect(res.body.http.routers['svc-grafana'].rule).toBe('Host(`grafana.example.com`)');
  });

  it('exposes prometheus+grafana routers for imported monitoring VMs', async () => {
    services.findMany.mockResolvedValue([
      svc({
        catalogSlug: 'imported-vm',
        ipAddress: '10.0.0.9',
        config: { service_type: 'prometheus' },
      }),
    ]);

    const res = await request(app).get('/traefik/config');

    expect(res.body.http.routers['svc-imported-vm-1234abcd-prometheus'].rule).toBe(
      'Host(`prometheus.example.com`)'
    );
    expect(res.body.http.services['svc-imported-vm-1234abcd-grafana'].loadBalancer.servers).toEqual(
      [{ url: 'http://10.0.0.9:3000' }]
    );
  });

  it('routes minecraft servers over TCP with SNI any', async () => {
    services.findMany.mockResolvedValue([
      svc({
        catalogSlug: 'imported-vm',
        ipAddress: '10.0.0.7',
        config: { service_type: 'minecraft' },
      }),
    ]);

    const res = await request(app).get('/traefik/config');

    expect(res.body.tcp.routers['svc-imported-vm-1234abcd-minecraft'].rule).toBe('HostSNI(`*`)');
    expect(
      res.body.tcp.services['svc-imported-vm-1234abcd-minecraft'].loadBalancer.servers
    ).toEqual([{ address: '10.0.0.7:25565' }]);
  });

  it('builds a load balancer for generic services with a host port', async () => {
    getDef.mockResolvedValue(null);
    services.findMany.mockResolvedValue([svc({ provisioningMode: 'container', hostPort: 10042 })]);

    const res = await request(app).get('/traefik/config');

    expect(res.body.http.services['svc-app'].loadBalancer.servers).toEqual([
      { url: 'http://10.0.0.5:10042' },
    ]);
  });

  it('skips services without a routable backend', async () => {
    getDef.mockResolvedValue(null);
    services.findMany.mockResolvedValue([svc({ hostPort: null, ipAddress: null })]);

    const res = await request(app).get('/traefik/config');

    // empty sections are omitted from the provider response
    expect(res.body.http).toEqual({});
  });
});
