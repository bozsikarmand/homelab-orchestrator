import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: false };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/rbac.js', () => ({
  requireCurrentOrg: () => (req: any, _res: any, next: any) => {
    req.orgMember = { role: 'ADMIN', orgId: req.user?.orgId };
    next();
  },
  requireOrg: () => (req: any, _res: any, next: any) => next(),
  requireServiceAccess: () => (_req: any, _res: any, next: any) => next(),
}));

const configStore = vi.hoisted(() => new Map<string, unknown>());

vi.mock('../services/config.js', () => ({
  getConfigService: () => ({
    getConfig: async (key: string) => configStore.get(key) ?? null,
    setConfig: async (key: string, value: unknown, _encrypted?: boolean) => {
      configStore.set(key, value);
    },
    deleteConfig: async (key: string) => {
      configStore.delete(key);
    },
  }),
  encryptAsync: vi.fn(),
  decryptAsync: vi.fn(),
  ConfigService: class {},
}));

const cfClientMock = vi.hoisted(() =>
  vi.fn(function () {
    return undefined;
  })
);

vi.mock('../services/cloudflare.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/cloudflare.js')>();
  return {
    ...actual,
    CloudflareClient: cfClientMock,
  };
});

vi.mock('../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

import {
  CloudflareClient,
  getCloudflareConfigKey,
  getCloudflareTokenKey,
} from '../services/cloudflare.js';
import { cloudflareRouter } from './cloudflare.js';

function primeClient(methods: Record<string, unknown>) {
  cfClientMock.mockImplementation(function () {
    return methods;
  });
}

function connectOrg(cfConfig: Record<string, unknown> = {}) {
  configStore.set(getCloudflareTokenKey('org-1'), 'cf-token');
  configStore.set(getCloudflareConfigKey('org-1'), {
    accountId: 'acc-1',
    accountName: 'Acme',
    zoneId: 'zone-1',
    zoneName: 'example.com',
    tunnelId: 'tunnel-1',
    tunnelName: 'homelab',
    ...cfConfig,
  });
}

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  configStore.clear();
  app = express();
  app.use(express.json());
  app.use('/cf', cloudflareRouter);
});

describe('cloudflare routes', () => {
  it('GET /status reports disconnected without config', async () => {
    const res = await request(app).get('/cf/status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ connected: false });
  });

  it('GET /status reports the stored connection details', async () => {
    connectOrg();
    const res = await request(app).get('/cf/status');
    expect(res.body).toEqual(
      expect.objectContaining({ connected: true, accountId: 'acc-1', tunnelName: 'homelab' })
    );
  });

  it('POST /connect verifies the token and auto-picks account, zone and tunnel', async () => {
    const verify = vi.fn().mockResolvedValue(undefined);
    primeClient({
      verify,
      listAccounts: vi.fn().mockResolvedValue([{ id: 'acc-1', name: 'Acme' }]),
      listZones: vi.fn().mockResolvedValue([{ id: 'zone-1', name: 'example.com' }]),
      listTunnels: vi.fn().mockResolvedValue([{ id: 'tunnel-1', name: 'homelab' }]),
    });

    const res = await request(app).post('/cf/connect').send({ apiToken: 'cf-token' });

    expect(res.status).toBe(200);
    expect(verify).toHaveBeenCalled();
    expect(configStore.get(getCloudflareTokenKey('org-1'))).toBe('cf-token');
    expect(configStore.get(getCloudflareConfigKey('org-1'))).toEqual(
      expect.objectContaining({ accountId: 'acc-1', zoneId: 'zone-1', tunnelId: 'tunnel-1' })
    );
  });

  it('POST /disconnect removes the token and config', async () => {
    connectOrg();
    const res = await request(app).post('/cf/disconnect').send({});
    expect(res.status).toBe(200);
    expect(configStore.has(getCloudflareTokenKey('org-1'))).toBe(false);
    expect(configStore.has(getCloudflareConfigKey('org-1'))).toBe(false);
  });

  it('GET /zones and /tunnels require a connection', async () => {
    expect((await request(app).get('/cf/zones')).status).toBe(400);
    expect((await request(app).get('/cf/tunnels')).status).toBe(400);
  });

  it('GET /zones lists zones through the client', async () => {
    connectOrg();
    primeClient({ listZones: vi.fn().mockResolvedValue([{ id: 'zone-1' }]) });
    const res = await request(app).get('/cf/zones');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: 'zone-1' }]);
  });

  it('POST /zones/select persists the chosen zone', async () => {
    connectOrg();
    const res = await request(app)
      .post('/cf/zones/select')
      .send({ zoneId: 'zone-2', zoneName: 'other.com' });
    expect(res.status).toBe(200);
    expect(configStore.get(getCloudflareConfigKey('org-1'))).toEqual(
      expect.objectContaining({ zoneId: 'zone-2', zoneName: 'other.com' })
    );
  });

  it('GET /tunnels and the token endpoint need an account', async () => {
    connectOrg({ accountId: undefined });
    expect((await request(app).get('/cf/tunnels')).status).toBe(400);
    expect((await request(app).get('/cf/tunnels/tunnel-1/token')).status).toBe(400);
  });

  it('GET /tunnels/:tunnelId/token returns the cloudflared token', async () => {
    connectOrg();
    primeClient({ getTunnelToken: vi.fn().mockResolvedValue('eyJhbGciOiJ') });
    const res = await request(app).get('/cf/tunnels/tunnel-1/token');
    expect(res.status).toBe(200);
    expect(res.body.token).toBe('eyJhbGciOiJ');
  });

  it('POST /dns creates a CNAME into the tunnel', async () => {
    connectOrg();
    primeClient({
      createCnameDnsRecord: vi.fn().mockResolvedValue({ id: 'rec-1', name: 'app.example.com' }),
    });
    const res = await request(app).post('/cf/dns').send({ subdomain: 'app' });
    expect(res.status).toBe(200);
    expect(CloudflareClient).toHaveBeenCalled();
    const client = cfClientMock.mock.results.at(-1)?.value;
    expect(client.createCnameDnsRecord).toHaveBeenCalledWith(
      'zone-1',
      'app.example.com',
      'tunnel-1'
    );
  });

  it('POST /dns requires zone and tunnel selection', async () => {
    connectOrg({ zoneId: undefined });
    expect((await request(app).post('/cf/dns').send({ subdomain: 'app' })).status).toBe(400);
  });

  it('manages tunnel ingress rules', async () => {
    connectOrg();
    const addIngressRule = vi.fn().mockResolvedValue(true);
    const removeIngressRule = vi.fn().mockResolvedValue(true);
    const getTunnelConfig = vi.fn().mockResolvedValue({ ingress: [] });
    primeClient({ addIngressRule, removeIngressRule, getTunnelConfig });

    const config = await request(app).get('/cf/tunnel-config');
    expect(config.status).toBe(200);

    const added = await request(app)
      .post('/cf/tunnel-config/ingress')
      .send({ hostname: 'app.example.com', service: 'http://localhost:8080' });
    expect(added.status).toBe(200);
    expect(addIngressRule).toHaveBeenCalledWith(
      'acc-1',
      'tunnel-1',
      'app.example.com',
      'http://localhost:8080'
    );

    const removed = await request(app).delete('/cf/tunnel-config/ingress/app.example.com');
    expect(removed.status).toBe(200);
    expect(removeIngressRule).toHaveBeenCalledWith('acc-1', 'tunnel-1', 'app.example.com');
  });

  it('POST /access-tokens creates a token and saves the secret encrypted', async () => {
    connectOrg();
    primeClient({
      createAccessServiceToken: vi.fn().mockResolvedValue({
        id: 'tok-1',
        name: 'homelab-orchestrator',
        client_id: 'client-id',
        client_secret: 'client-secret',
      }),
    });

    const res = await request(app).post('/cf/access-tokens').send({});

    expect(res.status).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({ id: 'tok-1', client_id: 'client-id', saved: true })
    );
    expect(configStore.get('secrets.cfaccess')).toEqual({
      cfAccessClientId: 'client-id',
      cfAccessClientSecret: 'client-secret',
    });
    expect(configStore.get(getCloudflareConfigKey('org-1'))).toEqual(
      expect.objectContaining({ accessClientId: 'client-id', accessTokenId: 'tok-1' })
    );
  });

  it('POST /access-tokens/select stores manually provided credentials', async () => {
    connectOrg();
    const res = await request(app)
      .post('/cf/access-tokens/select')
      .send({ clientId: 'id', clientSecret: 'secret' });
    expect(res.status).toBe(200);
    expect(configStore.get('secrets.cfaccess')).toEqual({
      cfAccessClientId: 'id',
      cfAccessClientSecret: 'secret',
    });
  });
});
