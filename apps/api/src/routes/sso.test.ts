process.env.JWT_SECRET = 'test-secret-at-least-32-characters-long';

import { vi, describe, it, expect, beforeEach } from 'vitest';

const mockRedisGet = vi.hoisted(() => vi.fn());
const mockRedisSetex = vi.hoisted(() => vi.fn());
const mockRedisDel = vi.hoisted(() => vi.fn());

vi.mock('../lib/redis.js', () => ({
  redis: {
    get: mockRedisGet,
    setex: mockRedisSetex,
    del: mockRedisDel,
  },
}));

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: {
    findUnique: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../services/oidc.js', () => ({
  getAuthorizationUrl: vi.fn().mockResolvedValue('https://idp.example.com/auth'),
  handleCallback: vi.fn().mockResolvedValue({
    user: { id: 'user-1', email: 'test@example.com' },
    accessToken: 'access',
    refreshToken: 'refresh',
    isNewUser: false,
  }),
  isOidcEnabled: vi.fn().mockResolvedValue(true),
  clearOidcCache: vi.fn(),
}));

vi.mock('../utils/cookies.js', () => ({
  setAuthCookies: vi.fn(),
}));

vi.mock('../services/audit.js', () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  getAuditContext: vi.fn().mockReturnValue({}),
}));

import { organizationRepository } from '../repositories/organization.js';
import request from 'supertest';
import express from 'express';
import { ssoRouter, signOidcState } from './sso.js';

const mockOrgRepo = organizationRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};

describe('ssoRouter OIDC state', () => {
  let app: express.Express;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisGet.mockResolvedValue(null);
    mockRedisSetex.mockResolvedValue('OK');
    mockRedisDel.mockResolvedValue(1);

    app = express();
    app.use('/sso', ssoRouter);
  });

  it('stores OIDC state in Redis with TTL during authorize', async () => {
    mockOrgRepo.findUnique.mockResolvedValue({
      id: 'org-1',
      name: 'Test Org',
      settings: {},
    });

    const res = await request(app).get('/sso/authorize/org-1');

    expect(res.status).toBe(302);
    expect(mockRedisSetex).toHaveBeenCalled();
    const [key, ttl, payload] = mockRedisSetex.mock.calls[0];
    expect(key).toMatch(/^oidc:state:/);
    expect(ttl).toBe(600);
    const parsed = JSON.parse(payload);
    expect(parsed.orgId).toBe('org-1');
    expect(parsed.nonce).toBeDefined();
    expect(parsed.signature).toBeDefined();
  });

  it('rejects callback when state is missing from Redis', async () => {
    mockRedisGet.mockResolvedValue(null);

    const res = await request(app).get('/sso/callback?state=missing-state');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid or expired state/i);
  });

  it('rejects callback when state signature is tampered', async () => {
    const state = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
    mockRedisGet.mockResolvedValue(
      JSON.stringify({ orgId: 'org-1', nonce: 'nonce-1', signature: 'bad-signature' })
    );

    const res = await request(app).get(`/sso/callback?state=${state}`);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid or expired state/i);
    expect(mockRedisDel).toHaveBeenCalled();
  });

  it('accepts callback with valid signed state from Redis', async () => {
    const state = 'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';
    const signature = signOidcState(state, 'org-1');
    mockRedisGet.mockResolvedValue(
      JSON.stringify({ orgId: 'org-1', nonce: 'nonce-1', signature })
    );

    const res = await request(app).get(`/sso/callback?state=${state}`);

    expect(res.status).toBe(302);
    expect(mockRedisDel).toHaveBeenCalled();
  });
});
