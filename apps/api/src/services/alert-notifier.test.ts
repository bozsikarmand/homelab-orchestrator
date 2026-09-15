import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/maintenanceWindow.js', () => ({
  maintenanceWindowRepository: repoMockH(['findFirst']),
}));
vi.mock('../repositories/organization.js', () => ({
  organizationRepository: repoMockH(['findFirst']),
}));
vi.mock('../repositories/user.js', () => ({ userRepository: repoMockH(['findMany']) }));

const configGetMock = vi.hoisted(() => vi.fn());
vi.mock('./config.js', () => ({
  getConfigService: () => ({ getConfig: configGetMock }),
  encryptAsync: vi.fn(),
  decryptAsync: vi.fn(),
  ConfigService: class {},
}));

const emailMock = vi.hoisted(() => ({
  isEmailEnabled: vi.fn(),
  sendEmail: vi.fn(),
}));
vi.mock('./email.js', () => emailMock);

vi.mock('../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

const wssClients = vi.hoisted(
  () => new Set<{ readyState: number; send: ReturnType<typeof vi.fn> }>()
);
vi.mock('../index.js', () => ({
  wss: { clients: wssClients },
}));

import { maintenanceWindowRepository } from '../repositories/maintenanceWindow.js';
import { organizationRepository } from '../repositories/organization.js';
import { userRepository } from '../repositories/user.js';
import {
  buildDiscordPayload,
  buildSlackPayload,
  buildTelegramText,
  notifyAlert,
  notifyAlertResolved,
} from './alert-notifier.js';

const maintenance = maintenanceWindowRepository as any;
const orgs = organizationRepository as any;
const users = userRepository as any;

const alert: any = {
  id: 'a1',
  title: 'CPU high',
  message: 'cpu usage 97%',
  severity: 'WARNING',
  firedAt: new Date('2026-09-15T12:00:00Z'),
};

function okResponse(): any {
  return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  maintenance.findFirst.mockResolvedValue(null);
  orgs.findFirst.mockResolvedValue(null); // quiet hours disabled
  configGetMock.mockResolvedValue(null);
  wssClients.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('alert payload builders', () => {
  it('discord embeds carry severity colors and the event prefix', () => {
    const critical = buildDiscordPayload('CPU high', 'msg', 'CRITICAL', 'fired') as any;
    expect(critical.embeds[0].color).toBe(0xdc2626);
    expect(critical.embeds[0].title).toBe('[FIRED] CPU high');

    const unknown = buildDiscordPayload('x', 'y', 'CUSTOM', 'resolved') as any;
    expect(unknown.embeds[0].color).toBe(0x6b7280);
  });

  it('slack picks an emoji per severity', () => {
    expect((buildSlackPayload('t', 'm', 'CRITICAL', 'fired') as any).text).toContain(
      ':rotating_light:'
    );
    expect((buildSlackPayload('t', 'm', 'INFO', 'fired') as any).text).toContain(
      ':information_source:'
    );
  });

  it('telegram text escapes markdown specials', () => {
    const text = buildTelegramText('disk [sda] full', 'use `df` _now_', 'WARNING', 'fired');
    expect(text).toContain('disk \\[sda\\] full');
    expect(text).toContain('use \\`df\\` \\_now\\_');
    expect(text.startsWith('⚠️')).toBe(true);
  });
});

describe('notifyAlert dispatch', () => {
  it('suppresses everything during a maintenance window', async () => {
    maintenance.findFirst.mockResolvedValue({ id: 'mw-1' });
    await notifyAlert(alert, { channels: ['discord', 'in_app'] } as any);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(wssClients.size).toBe(0);
  });

  it('suppresses non-critical external channels during quiet hours', async () => {
    orgs.findFirst.mockResolvedValue({
      quietHoursEnabled: true,
      quietHoursStart: 0,
      quietHoursEnd: 1439,
    });
    configGetMock.mockResolvedValue({ discordWebhookUrl: 'https://discord/hook' });
    wssClients.add({ readyState: 1, send: vi.fn() });

    await notifyAlert(alert, { channels: ['discord', 'in_app'] } as any);

    // discord suppressed, in_app still broadcast
    expect(fetchMock).not.toHaveBeenCalled();
    expect(wssClients.size).toBe(1);
    expect([...wssClients][0].send).toHaveBeenCalledWith(
      expect.stringContaining('"event":"fired"')
    );
  });

  it('still sends CRITICAL alerts during quiet hours', async () => {
    orgs.findFirst.mockResolvedValue({
      quietHoursEnabled: true,
      quietHoursStart: 0,
      quietHoursEnd: 1439,
    });
    configGetMock.mockResolvedValue({ discordWebhookUrl: 'https://discord/hook' });
    fetchMock.mockResolvedValue(okResponse());

    await notifyAlert({ ...alert, severity: 'CRITICAL' }, { channels: ['discord'] } as any);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://discord/hook',
      expect.objectContaining({ method: 'POST' })
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.embeds[0].color).toBe(0xdc2626);
  });

  it('sends alert email to all platform admins', async () => {
    emailMock.isEmailEnabled.mockResolvedValue(true);
    users.findMany.mockResolvedValue([{ email: 'a@b.co' }, { email: null }, { email: 'c@d.co' }]);

    await notifyAlert(alert, { channels: ['email'] } as any);

    expect(emailMock.sendEmail).toHaveBeenCalledWith(
      ['a@b.co', 'c@d.co'],
      '[WARNING] CPU high',
      expect.stringContaining('Alert fired: CPU high')
    );
  });

  it('skips email when SMTP is not configured', async () => {
    emailMock.isEmailEnabled.mockResolvedValue(false);
    await notifyAlert(alert, { channels: ['email'] } as any);
    expect(users.findMany).not.toHaveBeenCalled();
  });

  it('signs generic webhooks with the shared secret', async () => {
    configGetMock.mockResolvedValue([{ url: 'https://hooks.example/alert', secret: 'shh' }]);
    fetchMock.mockResolvedValue(okResponse());

    await notifyAlert(alert, { channels: ['webhook'] } as any);

    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://hooks.example/alert');
    expect(opts.headers['X-Webhook-Signature']).toMatch(/^[a-f0-9]{64}$/);
    const payload = JSON.parse(opts.body);
    expect(payload.event).toBe('fired');
    expect(payload.alert.title).toBe('CPU high');
  });

  it('maps severities to ntfy priorities and tags', async () => {
    configGetMock.mockResolvedValue({ ntfyUrl: 'https://ntfy.example/', ntfyTopic: 'alerts' });
    fetchMock.mockResolvedValue(okResponse());

    await notifyAlert({ ...alert, severity: 'CRITICAL' }, { channels: ['ntfy'] } as any);

    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://ntfy.example/alerts');
    expect(opts.headers.Priority).toBe('urgent');
    expect(opts.headers.Tags).toBe('rotating_light');
    expect(opts.body).toBe('cpu usage 97%');
  });

  it('isolated channel failures do not block the rest', async () => {
    configGetMock.mockImplementation(async (key: string) =>
      key === 'monitoring.notifications'
        ? { discordWebhookUrl: 'https://discord/bad', slackWebhookUrl: 'https://slack/ok' }
        : null
    );
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 500, text: async () => 'boom' })
      .mockResolvedValueOnce(okResponse());

    await notifyAlert(alert, { channels: ['discord', 'slack'] } as any);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const { logger } = await import('../lib/logger.js');
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('discord'),
      expect.anything()
    );
  });

  it('skips unconfigured channels silently', async () => {
    await notifyAlert(alert, { channels: ['discord', 'telegram', 'ntfy'] } as any);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('notifyAlertResolved', () => {
  it('broadcasts the resolution over the websocket', async () => {
    const client = { readyState: 1, send: vi.fn() };
    wssClients.add(client);
    await notifyAlertResolved(alert);
    expect(client.send).toHaveBeenCalledWith(expect.stringContaining('"event":"resolved"'));
  });
});
