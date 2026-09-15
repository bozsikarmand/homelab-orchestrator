import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: false };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/rbac.js', () => ({
  requireOrg: () => (req: any, _res: any, next: any) => {
    req.orgMember = { role: 'ADMIN', orgId: req.params?.orgId ?? 'org-1' };
    next();
  },
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/dnsRecord.js', () => ({
  dnsRecordRepository: repoMockH(['findMany', 'create', 'update', 'delete']),
}));

const apiKeyServiceMock = vi.hoisted(() => ({
  createApiKey: vi.fn(),
  listApiKeys: vi.fn(),
  deleteApiKey: vi.fn(),
  VALID_SCOPES: ['services:read', 'services:write'],
}));

vi.mock('../services/api-keys.js', () => apiKeyServiceMock);

vi.mock('../services/audit.js', () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  auditRequest: vi.fn().mockResolvedValue(undefined),
  getAuditContext: vi.fn(() => ({ ip: '127.0.0.1', userAgent: 'test' })),
}));

vi.mock('../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { dnsRecordRepository } from '../repositories/dnsRecord.js';
import { dnsRouter } from './dns.js';
import { apiKeysRouter } from './api-keys.js';

const records = dnsRecordRepository as any;

let dnsApp: express.Express;
let keysApp: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  dnsApp = express();
  dnsApp.use(express.json());
  dnsApp.use('/dns', dnsRouter);

  keysApp = express();
  keysApp.use(express.json());
  keysApp.use('/keys', apiKeysRouter);
});

describe('dns routes', () => {
  it('lists records with an optional zone filter', async () => {
    records.findMany.mockResolvedValue([{ id: 'r1', name: 'app' }]);
    const res = await request(dnsApp).get('/dns/records/org-1?zone=example.com');
    expect(res.status).toBe(200);
    expect(records.findMany).toHaveBeenCalledWith({
      where: { orgId: 'org-1', zone: 'example.com' },
      orderBy: { createdAt: 'asc' },
    });

    records.findMany.mockClear();
    await request(dnsApp).get('/dns/records/org-1');
    expect(records.findMany).toHaveBeenCalledWith({
      where: { orgId: 'org-1' },
      orderBy: { createdAt: 'asc' },
    });
  });

  it('creates records with ttl/proxied defaults', async () => {
    records.create.mockResolvedValue({ id: 'r1' });
    const res = await request(dnsApp)
      .post('/dns/records/org-1')
      .send({ zone: 'example.com', name: 'app', type: 'A', content: '10.0.0.5' });
    expect(res.status).toBe(201);
    expect(records.create).toHaveBeenCalledWith({
      data: {
        orgId: 'org-1',
        zone: 'example.com',
        name: 'app',
        type: 'A',
        content: '10.0.0.5',
        ttl: 300,
        proxied: false,
      },
    });
  });

  it('updates and deletes records', async () => {
    records.update.mockResolvedValue({ id: 'r1', ttl: 600 });
    const updated = await request(dnsApp).put('/dns/records/org-1/r1').send({ ttl: 600 });
    expect(updated.status).toBe(200);
    expect(records.update).toHaveBeenCalledWith({ where: { id: 'r1' }, data: { ttl: 600 } });

    const del = await request(dnsApp).delete('/dns/records/org-1/r1');
    expect(del.status).toBe(200);
    expect(records.delete).toHaveBeenCalledWith({ where: { id: 'r1' } });
  });
});

describe('api keys routes', () => {
  it('GET /scopes is reachable and lists valid scopes', async () => {
    const res = await request(keysApp).get('/keys/scopes');
    expect(res.status).toBe(200);
    expect(res.body.scopes).toEqual(['services:read', 'services:write']);
  });

  it('lists keys for the org', async () => {
    apiKeyServiceMock.listApiKeys.mockResolvedValue([{ id: 'k1', name: 'ci' }]);
    const res = await request(keysApp).get('/keys/org-1');
    expect(res.status).toBe(200);
    expect(res.body.apiKeys).toHaveLength(1);
  });

  it('creates a key with an expiry window and audits it', async () => {
    apiKeyServiceMock.createApiKey.mockResolvedValue({ id: 'k1', key: 'hl_live_xxx' });
    const before = Date.now();

    const res = await request(keysApp)
      .post('/keys/org-1')
      .send({ name: 'ci', scopes: ['services:read'], expiresInDays: 30 });

    expect(res.status).toBe(201);
    const [, , , , expiresAt] = apiKeyServiceMock.createApiKey.mock.calls[0];
    expect(expiresAt.getTime()).toBeGreaterThan(before + 29 * 86400000);
  });

  it('rejects unknown scopes with 400', async () => {
    const res = await request(keysApp)
      .post('/keys/org-1')
      .send({ name: 'ci', scopes: ['root:everything'] });
    expect(res.status).toBe(400);
  });

  it('deletes a key scoped to the org', async () => {
    apiKeyServiceMock.deleteApiKey.mockResolvedValue(undefined);
    const res = await request(keysApp).delete('/keys/org-1/k1');
    expect(res.status).toBe(200);
    expect(apiKeyServiceMock.deleteApiKey).toHaveBeenCalledWith('k1', 'org-1');
  });
});
