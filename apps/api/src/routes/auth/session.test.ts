import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../../utils/jwt.js', () => ({
  generateAccessToken: vi.fn().mockReturnValue('new-access-token'),
  generateRefreshToken: vi.fn().mockReturnValue('new-refresh-token'),
  getRefreshTokenExpiry: vi.fn().mockReturnValue(new Date('2030-01-01')),
  hashRefreshToken: vi.fn((t: string) => `hashed:${t}`),
}));

const cookieMock = vi.hoisted(() => ({
  setAuthCookies: vi.fn(),
  clearAuthCookies: vi.fn(),
}));

vi.mock('../../utils/cookies.js', () => cookieMock);

vi.mock('../../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = {
      userId: 'user-1',
      email: 'a@b.co',
      orgId: 'org-1',
      orgRole: 'ADMIN',
      mfaVerified: true,
    };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../services/audit.js', () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  auditRequest: vi.fn().mockResolvedValue(undefined),
  getAuditContext: vi.fn(() => ({ ip: '127.0.0.1', userAgent: 'test' })),
}));

const configGetMock = vi.hoisted(() => vi.fn());

vi.mock('../../services/config.js', () => ({
  ConfigService: class {
    getConfig = configGetMock;
  },
  getConfigService: vi.fn(),
  encryptAsync: vi.fn(),
  decryptAsync: vi.fn(),
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../../repositories/orgMember.js', () => ({
  orgMemberRepository: repoMockH(['findUnique']),
}));
vi.mock('../../repositories/session.js', () => ({
  sessionRepository: repoMockH([
    'findUnique',
    'update',
    'delete',
    'deleteMany',
    'findMany',
    'findFirst',
  ]),
}));
vi.mock('../../repositories/user.js', () => ({ userRepository: repoMockH(['findUnique']) }));
vi.mock('../../repositories/userDashboardWidget.js', () => ({
  userDashboardWidgetRepository: repoMockH(['findMany', 'createMany', 'upsert']),
}));
vi.mock('../../repositories/userNotificationPreference.js', () => ({
  userNotificationPreferenceRepository: repoMockH(['findUnique', 'upsert']),
}));

vi.mock('../../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { sessionRepository } from '../../repositories/session.js';
import { orgMemberRepository } from '../../repositories/orgMember.js';
import { userNotificationPreferenceRepository } from '../../repositories/userNotificationPreference.js';
import { userDashboardWidgetRepository } from '../../repositories/userDashboardWidget.js';
import { hashRefreshToken } from '../../utils/jwt.js';
import { sessionRouter } from './session.js';

const sessions = sessionRepository as any;
const orgMembers = orgMemberRepository as any;
const notifPrefs = userNotificationPreferenceRepository as any;
const widgets = userDashboardWidgetRepository as any;

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  configGetMock.mockReset();
  app = express();
  app.use(express.json());
  app.use('/auth', sessionRouter);
});

describe('session routes', () => {
  it('GET /mode reports bootstrap without keycloak config', async () => {
    configGetMock.mockResolvedValue(null);
    expect((await request(app).get('/auth/mode')).body).toEqual({ mode: 'bootstrap' });

    configGetMock.mockResolvedValue({
      enabled: true,
      issuerUrl: 'https://sso',
      clientId: 'app',
      realm: 'homelab',
    });
    const res = await request(app).get('/auth/mode');
    expect(res.body).toEqual({
      mode: 'keycloak',
      issuerUrl: 'https://sso',
      clientId: 'app',
      realm: 'homelab',
    });
  });

  it('POST /refresh rejects missing, invalid and expired tokens', async () => {
    expect((await request(app).post('/auth/refresh').send({})).status).toBe(400);

    sessions.findUnique.mockResolvedValue(null);
    expect((await request(app).post('/auth/refresh').send({ refreshToken: 'bad' })).status).toBe(
      401
    );

    sessions.findUnique.mockResolvedValue({
      id: 's1',
      expiresAt: new Date(Date.now() - 1000),
      user: { isActive: true },
    });
    const expired = await request(app).post('/auth/refresh').send({ refreshToken: 'old' });
    expect(expired.status).toBe(401);
    expect(sessions.delete).toHaveBeenCalledWith({ where: { id: 's1' } });

    sessions.findUnique.mockResolvedValue({
      id: 's1',
      expiresAt: new Date(Date.now() + 10000),
      user: { isActive: false },
    });
    expect((await request(app).post('/auth/refresh').send({ refreshToken: 'x' })).status).toBe(401);
  });

  it('POST /refresh rotates the refresh token and sets cookies', async () => {
    sessions.findUnique.mockResolvedValue({
      id: 's1',
      expiresAt: new Date(Date.now() + 10000),
      user: {
        id: 'user-1',
        email: 'a@b.co',
        isActive: true,
        orgMemberships: [{ role: 'ADMIN', org: { id: 'org-1', name: 'Acme', slug: 'acme' } }],
      },
    });
    sessions.update.mockResolvedValue({});

    const res = await request(app).post('/auth/refresh').send({ refreshToken: 'old-refresh' });

    expect(res.status).toBe(200);
    expect(sessions.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { refreshToken: 'hashed:old-refresh' } })
    );
    expect(sessions.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { refreshToken: 'hashed:new-refresh-token', expiresAt: new Date('2030-01-01') },
    });
    expect(cookieMock.setAuthCookies).toHaveBeenCalledWith(
      expect.anything(),
      'new-access-token',
      'new-refresh-token'
    );
  });

  it('POST /logout deletes the scoped session or all user sessions', async () => {
    const scoped = await request(app).post('/auth/logout').send({ refreshToken: 'tok' });
    expect(scoped.status).toBe(200);
    expect(sessions.deleteMany).toHaveBeenCalledWith({
      where: { refreshToken: 'hashed:tok', userId: 'user-1' },
    });

    await request(app).post('/auth/logout').send({});
    expect(sessions.deleteMany).toHaveBeenLastCalledWith({ where: { userId: 'user-1' } });
    expect(cookieMock.clearAuthCookies).toHaveBeenCalled();
  });

  it('lists and revokes sessions', async () => {
    sessions.findMany.mockResolvedValue([{ id: 's1' }]);
    expect((await request(app).get('/auth/sessions')).body.sessions).toHaveLength(1);

    sessions.findFirst.mockResolvedValueOnce(null);
    expect((await request(app).delete('/auth/sessions/s9')).status).toBe(404);

    sessions.findFirst.mockResolvedValue({ id: 's1' });
    sessions.delete.mockResolvedValue({});
    expect((await request(app).delete('/auth/sessions/s1')).status).toBe(200);
    expect(sessions.delete).toHaveBeenCalledWith({ where: { id: 's1' } });
  });

  it('notification preferences return defaults and upsert updates', async () => {
    notifPrefs.findUnique.mockResolvedValue(null);
    const defaults = await request(app).get('/auth/me/notifications');
    expect(defaults.body).toEqual(
      expect.objectContaining({ email: true, onJobSuccess: false, onJobFailure: true, discord: '' })
    );

    notifPrefs.upsert.mockResolvedValue({ userId: 'user-1', onJobSuccess: true });
    const updated = await request(app)
      .put('/auth/me/notifications')
      .send({ onJobSuccess: true, discord: 'https://discord/hook' });
    expect(updated.status).toBe(200);
    expect(notifPrefs.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1' },
        update: expect.objectContaining({ onJobSuccess: true, discord: 'https://discord/hook' }),
      })
    );
  });

  it('switch-org validates membership and reissues the access token', async () => {
    expect((await request(app).post('/auth/switch-org').send({})).status).toBe(400);

    orgMembers.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).post('/auth/switch-org').send({ orgId: 'org-2' })).status).toBe(403);

    orgMembers.findUnique.mockResolvedValue({
      role: 'VIEWER',
      org: { id: 'org-2', name: 'Beta', slug: 'beta' },
    });
    const res = await request(app).post('/auth/switch-org').send({ orgId: 'org-2' });
    expect(res.status).toBe(200);
    expect(res.body.currentOrg).toEqual({
      id: 'org-2',
      name: 'Beta',
      slug: 'beta',
      role: 'VIEWER',
    });
    // the new token lands in the accessToken cookie
    const setCookie = res.headers['set-cookie']?.join(';') ?? '';
    expect(setCookie).toContain('accessToken=new-access-token');
  });

  it('dashboard widgets seed defaults and upsert updates', async () => {
    widgets.findMany
      .mockResolvedValueOnce([]) // first read: nothing stored
      .mockResolvedValueOnce([{ type: 'servers' }]); // re-read after seeding
    widgets.createMany.mockResolvedValue({ count: 6 });

    const res = await request(app).get('/auth/me/dashboard-widgets');
    expect(widgets.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ userId: 'user-1', type: 'servers' }),
      ]),
    });
    expect(res.body.widgets).toEqual([{ type: 'servers' }]);

    widgets.findMany.mockResolvedValue([{ type: 'costs', visible: false }]);
    const updated = await request(app)
      .put('/auth/me/dashboard-widgets')
      .send({ widgets: [{ type: 'costs', visible: false, sortOrder: 3 }] });
    expect(updated.status).toBe(200);
    expect(widgets.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId_type: { userId: 'user-1', type: 'costs' } },
        update: { visible: false, sortOrder: 3 },
      })
    );
  });
});
