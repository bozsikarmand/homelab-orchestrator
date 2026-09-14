import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const wssRef = vi.hoisted(() => ({
  wss: null as null | { clients: Array<{ readyState: number; send: ReturnType<typeof vi.fn> }> },
}));

vi.mock('../index.js', () => ({
  get wss() {
    return wssRef.wss;
  },
}));

vi.mock('./email.js', () => ({
  isEmailEnabled: vi.fn().mockResolvedValue(true),
  sendEmail: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../repositories/maintenanceWindow.js', () => ({
  maintenanceWindowRepository: { findFirst: vi.fn() },
}));

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: { findFirst: vi.fn() },
}));

vi.mock('../repositories/user.js', () => ({
  userRepository: { findMany: vi.fn() },
}));

vi.mock('./config.js', () => ({
  getConfigService: vi.fn(),
}));

import { isEmailEnabled, sendEmail } from './email.js';
import { maintenanceWindowRepository } from '../repositories/maintenanceWindow.js';
import { organizationRepository } from '../repositories/organization.js';
import { userRepository } from '../repositories/user.js';
import { getConfigService } from './config.js';
import { notifyAlert, notifyAlertResolved } from './alert-notifier.js';

const findFirstMW = maintenanceWindowRepository.findFirst as unknown as ReturnType<typeof vi.fn>;
const findFirstOrg = organizationRepository.findFirst as unknown as ReturnType<typeof vi.fn>;
const findManyUsers = userRepository.findMany as unknown as ReturnType<typeof vi.fn>;
const getConfigServiceMock = getConfigService as unknown as ReturnType<typeof vi.fn>;
const fetchMock = vi.fn();

const alert = {
  id: 'alert-1',
  title: 'CPU high',
  message: 'cpu > 90%',
  severity: 'WARNING',
  status: 'FIRING',
  firedAt: new Date('2026-09-14T12:00:00Z'),
} as any;

const rule = (channels: string[]) => ({ channels }) as any;

function configService(notifications: Record<string, unknown> | null, webhooks: unknown = null) {
  return {
    getConfig: vi.fn().mockImplementation((key: string) => {
      if (key === 'monitoring.notifications') return Promise.resolve(notifications);
      if (key === 'monitoring.webhooks') return Promise.resolve(webhooks);
      return Promise.resolve(null);
    }),
  };
}

describe('notifyAlert', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    findFirstMW.mockResolvedValue(null); // no maintenance window
    findFirstOrg.mockResolvedValue(null); // no quiet hours
    findManyUsers.mockResolvedValue([{ email: 'admin@x.dev' }]);
    (isEmailEnabled as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    getConfigServiceMock.mockReturnValue(configService(null));
    wssRef.wss = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    wssRef.wss = null;
  });

  it('suppresses everything during a maintenance window', async () => {
    findFirstMW.mockResolvedValue({ id: 'mw-1' });
    await notifyAlert(alert, rule(['email', 'discord', 'in_app']));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('suppresses non-critical channels during quiet hours, except in_app', async () => {
    findFirstOrg.mockResolvedValue({
      quietHoursEnabled: true,
      quietHoursStart: 0, // 00:00
      quietHoursEnd: 1439, // 23:59
    });
    await notifyAlert(alert, rule(['email', 'in_app']));
    expect(sendEmail).not.toHaveBeenCalled(); // suppressed

    const client = { readyState: 1, send: vi.fn() };
    wssRef.wss = { clients: [client] };
    await notifyAlert(alert, rule(['in_app']));
    expect(client.send).toHaveBeenCalled();
  });

  it('still sends CRITICAL alerts during quiet hours', async () => {
    findFirstOrg.mockResolvedValue({
      quietHoursEnabled: true,
      quietHoursStart: 0,
      quietHoursEnd: 1439,
    });
    await notifyAlert({ ...alert, severity: 'CRITICAL' }, rule(['email']));
    expect(sendEmail).toHaveBeenCalled();
  });

  it('sends alert emails to all platform admins', async () => {
    findManyUsers.mockResolvedValue([{ email: 'a@x.dev' }, { email: null }, { email: 'b@x.dev' }]);
    await notifyAlert(alert, rule(['email']));
    expect(sendEmail).toHaveBeenCalledWith(
      ['a@x.dev', 'b@x.dev'],
      '[WARNING] CPU high',
      expect.stringContaining('Alert fired: CPU high')
    );
  });

  it('skips email when disabled or without recipients', async () => {
    (isEmailEnabled as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    await notifyAlert(alert, rule(['email']));
    expect(sendEmail).not.toHaveBeenCalled();

    (isEmailEnabled as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    findManyUsers.mockResolvedValue([]);
    await notifyAlert(alert, rule(['email']));
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('posts signed webhooks for every configured endpoint', async () => {
    getConfigServiceMock.mockReturnValue(
      configService(null, [{ url: 'https://hooks.example/x', secret: 'shh' }])
    );
    await notifyAlert(alert, rule(['webhook']));
    expect(fetchMock).toHaveBeenCalledWith(
      'https://hooks.example/x',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          'X-Webhook-Signature': expect.any(String),
        }),
      })
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.event).toBe('fired');
    expect(body.alert.id).toBe('alert-1');
  });

  it('posts to discord and telegram with the right payloads', async () => {
    getConfigServiceMock.mockReturnValue(
      configService({
        discordWebhookUrl: 'https://discord.webhook/x',
        telegramBotToken: 'bot-tok',
        telegramChatId: 'chat-1',
      })
    );
    await notifyAlert(alert, rule(['discord', 'telegram']));

    const discord = fetchMock.mock.calls.find((c) => String(c[0]).includes('discord.webhook'));
    expect(discord).toBeDefined();
    expect(JSON.parse(discord[1].body).embeds[0].title).toContain('CPU high');

    const telegram = fetchMock.mock.calls.find((c) => String(c[0]).includes('api.telegram.org'));
    expect(telegram).toBeDefined();
    expect(JSON.parse(telegram[1].body).chat_id).toBe('chat-1');
  });

  it('posts to ntfy with severity-derived priority and optional auth', async () => {
    getConfigServiceMock.mockReturnValue(
      configService({ ntfyUrl: 'https://ntfy.sh/', ntfyTopic: 'alerts', ntfyToken: 'tk' })
    );
    await notifyAlert({ ...alert, severity: 'CRITICAL' }, rule(['ntfy']));
    expect(fetchMock).toHaveBeenCalledWith(
      'https://ntfy.sh/alerts',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Priority: 'urgent', Authorization: 'Bearer tk' }),
      })
    );
  });

  it('broadcasts in-app alerts to open websocket clients only', async () => {
    const open = { readyState: 1, send: vi.fn() };
    const closed = { readyState: 3, send: vi.fn() };
    wssRef.wss = { clients: [open, closed] };
    await notifyAlert(alert, rule(['in_app']));
    expect(open.send).toHaveBeenCalledTimes(1);
    expect(closed.send).not.toHaveBeenCalled();
    const message = JSON.parse(open.send.mock.calls[0][0]);
    expect(message.type).toBe('alert');
    expect(message.event).toBe('fired');
  });

  it('keeps notifying other channels when one fails', async () => {
    getConfigServiceMock.mockReturnValue(
      configService({ discordWebhookUrl: 'https://discord.webhook/x' })
    );
    fetchMock.mockImplementation((url: string) =>
      String(url).includes('discord')
        ? Promise.resolve({ ok: false, status: 500 })
        : Promise.resolve({ ok: true, status: 200 })
    );
    const client = { readyState: 1, send: vi.fn() };
    wssRef.wss = { clients: [client] };
    await notifyAlert(alert, rule(['discord', 'in_app']));
    expect(client.send).toHaveBeenCalled(); // in_app still delivered
  });
});

describe('notifyAlertResolved', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wssRef.wss = null;
  });

  it('broadcasts the resolution best-effort', async () => {
    const client = { readyState: 1, send: vi.fn() };
    wssRef.wss = { clients: [client] };
    await notifyAlertResolved(alert);
    const message = JSON.parse(client.send.mock.calls[0][0]);
    expect(message.event).toBe('resolved');
  });

  it('never throws when the websocket server is unavailable', async () => {
    wssRef.wss = null;
    await expect(notifyAlertResolved(alert)).resolves.toBeUndefined();
  });
});
