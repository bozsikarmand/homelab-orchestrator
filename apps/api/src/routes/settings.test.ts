import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: true };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
  invalidateAuthModeCache: vi.fn().mockResolvedValue(undefined),
}));

const configStore = vi.hoisted(() => new Map<string, { value: unknown; encrypted: boolean }>());

vi.mock('../services/config.js', () => ({
  getConfigService: () => ({
    getConfig: async (key: string) => configStore.get(key)?.value ?? null,
    setConfig: async (key: string, value: unknown, encrypted = false) => {
      configStore.set(key, { value, encrypted });
    },
    deleteConfig: async (key: string) => {
      configStore.delete(key);
    },
    getAllConfig: async () =>
      Object.fromEntries([...configStore.entries()].map(([k, v]) => [k, v.value])),
    getSetupStatus: async () => ({
      isComplete: true,
      currentStep: 'complete',
      completedSteps: ['welcome'],
      providers: { provider: true, email: true },
      hasAdmin: true,
    }),
  }),
  encryptAsync: vi.fn(),
  decryptAsync: vi.fn(),
  ConfigService: class {},
}));

const baoClientMock = vi.hoisted(() =>
  vi.fn(function () {
    return undefined;
  })
);
const getBaoClientMock = vi.hoisted(() => vi.fn());

vi.mock('../services/openbao.js', () => ({
  OpenBaoClient: baoClientMock,
}));

vi.mock('../services/openbao-factory.js', () => ({
  getOpenBaoClient: getBaoClientMock,
}));

vi.mock('../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/env-writer.js', () => ({
  updateEnvValue: vi.fn(),
}));

vi.mock('../services/email.js', () => ({
  invalidateEmailCache: vi.fn().mockResolvedValue(undefined),
  sendEmail: vi.fn(),
  sendJobStatusEmail: vi.fn(),
  sendInviteEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  isEmailEnabled: vi.fn(),
}));

vi.mock('../services/alert-notifier.js', () => ({
  notifyAlert: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { invalidateAuthModeCache } from '../middleware/auth.js';
import { updateEnvValue } from '../lib/env-writer.js';
import { notifyAlert } from '../services/alert-notifier.js';
import { settingsRouter } from './settings.js';

const invalidateCache = invalidateAuthModeCache as unknown as ReturnType<typeof vi.fn>;
const updateEnv = updateEnvValue as unknown as ReturnType<typeof vi.fn>;
const notify = notifyAlert as unknown as ReturnType<typeof vi.fn>;

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  configStore.clear();
  app = express();
  app.use(express.json());
  app.use('/settings', settingsRouter);
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(err.statusCode ?? 500).json({ message: err.message });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('settings routes', () => {
  it('GET /config/:key masks sensitive values only', async () => {
    // the route masks keys containing password/secret/token/key
    configStore.set('api.token', { value: 'secret', encrypted: true });
    configStore.set('smtp.host', { value: 'smtp.x', encrypted: false });

    const token = await request(app).get('/settings/config/api.token');
    expect(token.body.value).toBe('***configured***');

    const host = await request(app).get('/settings/config/smtp.host');
    expect(host.body.value).toBe('smtp.x');

    const missing = await request(app).get('/settings/config/nope');
    expect(missing.body.value).toBeNull();
  });

  it('PUT / stores updates with encryption for sensitive keys', async () => {
    const res = await request(app)
      .put('/settings')
      .send({ 'smtp.host': 'smtp.x', 'api.token': 'secret', retries: 3 });

    expect(res.status).toBe(200);
    expect(configStore.get('smtp.host')).toEqual({ value: 'smtp.x', encrypted: false });
    expect(configStore.get('api.token')).toEqual({ value: 'secret', encrypted: true });
    expect(configStore.get('retries')).toEqual({ value: 3, encrypted: false });
  });

  it('GET /setup/status is public and reports the wizard state', async () => {
    const res = await request(app).get('/settings/setup/status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({ isComplete: true, currentStep: 'complete' })
    );
  });

  it('GET /secrets reports configured+healthy state', async () => {
    const notConfigured = await request(app).get('/settings/secrets');
    expect(notConfigured.body).toEqual({ configured: false, healthy: false, autoDetected: false });

    configStore.set('secrets.openbao', {
      value: { url: 'https://bao:8200', token: 't' },
      encrypted: true,
    });
    baoClientMock.mockImplementation(function () {
      return { healthCheck: vi.fn().mockResolvedValue({ healthy: true, version: '2.0.0' }) };
    });
    const healthy = await request(app).get('/settings/secrets');
    expect(healthy.body).toEqual(
      expect.objectContaining({ configured: true, healthy: true, version: '2.0.0' })
    );
  });

  it('PUT /secrets refuses unhealthy backends', async () => {
    baoClientMock.mockImplementation(function () {
      return { healthCheck: vi.fn().mockResolvedValue({ healthy: false, error: 'sealed' }) };
    });
    const res = await request(app)
      .put('/settings/secrets')
      .send({ url: 'https://bao:8200', token: 't' });
    expect(res.status).toBe(400);
  });

  it('GET /auth reflects the configured mode', async () => {
    const bootstrap = await request(app).get('/settings/auth');
    expect(bootstrap.body).toEqual({ configured: false, enabled: false, mode: 'bootstrap' });

    configStore.set('auth.keycloak', {
      value: {
        enabled: true,
        issuerUrl: 'https://sso/realms/homelab',
        clientId: 'app',
        realm: 'homelab',
      },
      encrypted: true,
    });
    const keycloak = await request(app).get('/settings/auth');
    expect(keycloak.body.mode).toBe('keycloak');
  });

  it('PUT /auth validates OIDC discovery before saving', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    const unreachable = await request(app)
      .put('/settings/auth')
      .send({ enabled: true, issuerUrl: 'https://sso', clientId: 'app' });
    expect(unreachable.status).toBe(400);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    const saved = await request(app)
      .put('/settings/auth')
      .send({ enabled: true, issuerUrl: 'https://sso/', clientId: 'app' });
    expect(saved.status).toBe(200);
    expect(configStore.get('auth.keycloak')?.value).toEqual(
      expect.objectContaining({ enabled: true, realm: 'homelab' })
    );
    expect(invalidateCache).toHaveBeenCalled();
  });

  it('DELETE /auth reverts to bootstrap mode', async () => {
    configStore.set('auth.keycloak', { value: { enabled: true }, encrypted: true });
    const res = await request(app).delete('/settings/auth');
    expect(res.status).toBe(200);
    expect(configStore.has('auth.keycloak')).toBe(false);
    expect(invalidateCache).toHaveBeenCalled();
  });

  it('GET /smtp prefers SystemConfig over env and masks the password', async () => {
    process.env.SMTP_HOST = 'env-smtp';
    process.env.SMTP_PASS = 'env-pass';
    const fromEnv = await request(app).get('/settings/smtp');
    expect(fromEnv.body).toEqual(
      expect.objectContaining({ configured: true, host: 'env-smtp', pass: '***configured***' })
    );
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PASS;

    configStore.set('smtp.host', { value: 'cfg-smtp', encrypted: false });
    configStore.set('smtp.pass', { value: 'cfg-pass', encrypted: true });
    const fromConfig = await request(app).get('/settings/smtp');
    expect(fromConfig.body.host).toBe('cfg-smtp');
  });

  it('PUT /smtp persists encrypted, syncs env and best-effort OpenBao', async () => {
    getBaoClientMock.mockResolvedValue({
      request: vi.fn().mockResolvedValue({}),
    });

    const res = await request(app)
      .put('/settings/smtp')
      .send({ host: 'smtp.x', port: '587', user: 'u', pass: 'p', from: 'f@x.co' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, openbao: true, restartRequired: false });
    expect(configStore.get('smtp.pass')).toEqual({ value: 'p', encrypted: true });
    expect(configStore.get('smtp.host')?.value).toBe('smtp.x');
    expect(updateEnv).toHaveBeenCalledWith('SMTP_HOST', 'smtp.x');
    expect(updateEnv).toHaveBeenCalledWith('SMTP_PASS', 'p');
  });

  it('notifications: masked read, sentinel-preserving update, webhook list', async () => {
    configStore.set('monitoring.notifications', {
      value: { discordWebhookUrl: 'https://discord/hook', telegramChatId: '42' },
      encrypted: true,
    });
    const read = await request(app).get('/settings/notifications');
    expect(read.body).toEqual(
      expect.objectContaining({
        configured: true,
        discordWebhookUrl: '***configured***',
        telegramChatId: '42',
      })
    );

    const updated = await request(app)
      .put('/settings/notifications')
      .send({ discordWebhookUrl: '***configured***', telegramChatId: '43' });
    expect(updated.status).toBe(200);
    expect(configStore.get('monitoring.notifications')?.value).toEqual(
      expect.objectContaining({ discordWebhookUrl: 'https://discord/hook', telegramChatId: '43' })
    );

    configStore.set('monitoring.webhooks', {
      value: [{ url: 'https://hook.x', secret: 'shh' }],
      encrypted: true,
    });
    const webhooks = await request(app).get('/settings/notifications/webhooks');
    expect(webhooks.body.webhooks).toEqual([{ url: 'https://hook.x', secret: '***configured***' }]);
  });

  it('POST /notifications/test dispatches a synthetic alert to one channel', async () => {
    const res = await request(app).post('/settings/notifications/test').send({ channel: 'ntfy' });
    expect(res.status).toBe(200);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'test', title: 'Test notification' }),
      { channels: ['ntfy'] }
    );
  });
});
