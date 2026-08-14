import { maintenanceWindowRepository } from '../repositories/maintenanceWindow.js';
import { organizationRepository } from '../repositories/organization.js';
import { userRepository } from '../repositories/user.js';
import { logger } from '../lib/logger.js';
import type { Alert, AlertRule } from '../generated/prisma/client.js';
import { getConfigService } from './config.js';
import { dispatchWebhook } from './webhook-dispatcher.js';

export async function isInMaintenanceWindow(orgId: string): Promise<boolean> {
  const now = new Date();
  const windows = await maintenanceWindowRepository.findMany({
    where: { orgId, enabled: true, endsAt: { gte: now } },
  });

  for (const w of windows) {
    let start = w.startsAt;
    let end = w.endsAt;
    if (w.recurring) {
      // Normalize to today's date preserving time
      const setDate = (d: Date) => {
        const base = new Date(now);
        base.setHours(d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
        return base;
      };
      start = setDate(start);
      end = setDate(end);
      if (end < start) end.setDate(end.getDate() + 1);
    }
    if (now >= start && now <= end) return true;
  }
  return false;
}

/**
 * Chat/webhook notification channel configuration (system config key
 * `monitoring.notifications`, stored encrypted).
 */
export interface NotificationChannelConfig {
  discordWebhookUrl?: string;
  slackWebhookUrl?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
  ntfyUrl?: string;
  ntfyTopic?: string;
  ntfyToken?: string;
}

const SEVERITY_COLORS: Record<string, number> = {
  CRITICAL: 0xdc2626, // red-600
  WARNING: 0xd97706, // amber-600
  INFO: 0x2563eb, // blue-600
};

/** Discord webhook payload (embed with severity color). */
export function buildDiscordPayload(
  title: string,
  message: string,
  severity: string,
  event: string
): object {
  return {
    embeds: [
      {
        title: `[${event.toUpperCase()}] ${title}`,
        description: message,
        color: SEVERITY_COLORS[severity] ?? 0x6b7280,
        footer: { text: 'Homelab Orchestrator' },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

/** Slack incoming-webhook payload (plain text with emoji marker). */
export function buildSlackPayload(
  title: string,
  message: string,
  severity: string,
  event: string
): object {
  const emoji =
    severity === 'CRITICAL'
      ? ':rotating_light:'
      : severity === 'WARNING'
        ? ':warning:'
        : ':information_source:';
  return { text: `${emoji} *[${event.toUpperCase()}] ${title}*\n${message}` };
}

/** Telegram sendMessage text (Markdown). */
export function buildTelegramText(
  title: string,
  message: string,
  severity: string,
  event: string
): string {
  const emoji = severity === 'CRITICAL' ? '🚨' : severity === 'WARNING' ? '⚠️' : 'ℹ️';
  return `${emoji} *[${event.toUpperCase()}] ${escapeMarkdown(title)}*\n${escapeMarkdown(message)}`;
}

function escapeMarkdown(text: string): string {
  return text.replace(/([_*[\]`])/g, '\\$1');
}

/**
 * Send notifications for a fired alert via the rule's configured channels.
 */
function minutesFromMidnight(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

export async function isInQuietHours(): Promise<boolean> {
  const org = await organizationRepository.findFirst({
    select: { quietHoursEnabled: true, quietHoursStart: true, quietHoursEnd: true },
  });
  if (!org?.quietHoursEnabled || org.quietHoursStart == null || org.quietHoursEnd == null)
    return false;

  const now = minutesFromMidnight(new Date());
  if (org.quietHoursStart < org.quietHoursEnd) {
    return now >= org.quietHoursStart && now <= org.quietHoursEnd;
  }
  return now >= org.quietHoursStart || now <= org.quietHoursEnd;
}

export async function notifyAlert(alert: Alert, rule: AlertRule): Promise<void> {
  const inMaintenance = await maintenanceWindowRepository.findFirst({
    where: { enabled: true, startsAt: { lte: new Date() }, endsAt: { gte: new Date() } },
  });
  if (inMaintenance) {
    logger.log(`Alert ${alert.id} suppressed due to active maintenance window ${inMaintenance.id}`);
    return;
  }

  const inQuietHours = await isInQuietHours();

  for (const channel of rule.channels) {
    if (inQuietHours && alert.severity !== 'CRITICAL' && channel !== 'in_app') {
      logger.log(`Alert ${alert.id} suppressed during quiet hours for channel ${channel}`);
      continue;
    }
    try {
      switch (channel) {
        case 'email':
          await sendAlertEmail(alert, 'fired');
          break;
        case 'webhook':
          await sendWebhook(alert, 'fired');
          break;
        case 'discord':
        case 'slack':
        case 'telegram':
        case 'ntfy':
          await sendChatChannel(channel, alert, 'fired');
          break;
        case 'in_app':
          await broadcastAlert(alert, 'fired');
          break;
      }
    } catch (err) {
      logger.error(`Alert notification failed (${channel}):`, err);
    }
  }
}

/**
 * Send notifications when an alert is resolved.
 */
export async function notifyAlertResolved(alert: Alert): Promise<void> {
  try {
    await broadcastAlert(alert, 'resolved');
  } catch {
    /* best effort */
  }
}

// ---------------------------------------------------------------------------
// Email (to all platform admins)
// ---------------------------------------------------------------------------

async function sendAlertEmail(alert: Alert, event: 'fired' | 'resolved'): Promise<void> {
  const { isEmailEnabled, sendEmail } = await import('./email.js');
  if (!(await isEmailEnabled())) return;

  const admins = await userRepository.findMany({
    where: { isPlatformAdmin: true },
    select: { email: true },
  });
  const recipients = admins.map((a) => a.email).filter((e): e is string => !!e);
  if (recipients.length === 0) return;

  const subject = `[${alert.severity}] ${alert.title}`;
  const text = [
    `Alert ${event}: ${alert.title}`,
    '',
    alert.message,
    '',
    `Severity: ${alert.severity}`,
    `Fired at: ${alert.firedAt.toISOString()}`,
    '',
    'This is an automated message from Homelab Orchestrator.',
  ].join('\n');

  await sendEmail(recipients, subject, text);
}

// ---------------------------------------------------------------------------
// Generic JSON webhook
// ---------------------------------------------------------------------------

async function sendWebhook(alert: Alert, event: 'fired' | 'resolved'): Promise<void> {
  const configService = getConfigService();
  const webhooks =
    await configService.getConfig<Array<{ url: string; secret?: string }>>('monitoring.webhooks');
  if (!webhooks || webhooks.length === 0) return;

  const payload = JSON.stringify({
    event,
    alert: {
      id: alert.id,
      title: alert.title,
      message: alert.message,
      severity: alert.severity,
      firedAt: alert.firedAt,
    },
    timestamp: new Date().toISOString(),
  });

  for (const wh of webhooks) {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };

      if (wh.secret) {
        const crypto = await import('crypto');
        const signature = crypto.createHmac('sha256', wh.secret).update(payload).digest('hex');
        headers['X-Webhook-Signature'] = signature;
      }

      await fetch(wh.url, { method: 'POST', headers, body: payload });
    } catch (err) {
      logger.error(`Webhook ${wh.url} failed:`, err);
    }
  }
}

// ---------------------------------------------------------------------------
// Chat channels (Discord / Slack / Telegram / ntfy)
// ---------------------------------------------------------------------------

async function sendChatChannel(
  channel: string,
  alert: Alert,
  event: 'fired' | 'resolved'
): Promise<void> {
  const configService = getConfigService();
  const cfg = await configService.getConfig<NotificationChannelConfig>('monitoring.notifications');
  if (!cfg) return;

  switch (channel) {
    case 'discord': {
      if (!cfg.discordWebhookUrl) return;
      const res = await fetch(cfg.discordWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          buildDiscordPayload(alert.title, alert.message, alert.severity, event)
        ),
      });
      if (!res.ok) throw new Error(`Discord webhook returned ${res.status}`);
      break;
    }
    case 'slack': {
      if (!cfg.slackWebhookUrl) return;
      const res = await fetch(cfg.slackWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildSlackPayload(alert.title, alert.message, alert.severity, event)),
      });
      if (!res.ok) throw new Error(`Slack webhook returned ${res.status}`);
      break;
    }
    case 'telegram': {
      if (!cfg.telegramBotToken || !cfg.telegramChatId) return;
      const res = await fetch(`https://api.telegram.org/bot${cfg.telegramBotToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: cfg.telegramChatId,
          text: buildTelegramText(alert.title, alert.message, alert.severity, event),
          parse_mode: 'Markdown',
        }),
      });
      if (!res.ok) throw new Error(`Telegram API returned ${res.status}`);
      break;
    }
    case 'ntfy': {
      if (!cfg.ntfyUrl || !cfg.ntfyTopic) return;
      const headers: Record<string, string> = {
        Title: `[${event.toUpperCase()}] ${alert.title}`,
        Priority:
          alert.severity === 'CRITICAL'
            ? 'urgent'
            : alert.severity === 'WARNING'
              ? 'high'
              : 'default',
        Tags: alert.severity === 'CRITICAL' ? 'rotating_light' : 'warning',
      };
      if (cfg.ntfyToken) headers.Authorization = `Bearer ${cfg.ntfyToken}`;
      const res = await fetch(`${cfg.ntfyUrl.replace(/\/$/, '')}/${cfg.ntfyTopic}`, {
        method: 'POST',
        headers,
        body: alert.message,
      });
      if (!res.ok) throw new Error(`ntfy returned ${res.status}`);
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// In-app (WebSocket broadcast)
// ---------------------------------------------------------------------------

async function broadcastAlert(alert: Alert, event: 'fired' | 'resolved'): Promise<void> {
  try {
    // Dynamic import to avoid circular dependency with index.ts
    const { wss } = await import('../index.js');
    if (!wss) return;

    const message = JSON.stringify({
      type: 'alert',
      event,
      data: {
        id: alert.id,
        title: alert.title,
        message: alert.message,
        severity: alert.severity,
        status: alert.status,
        firedAt: alert.firedAt,
      },
    });

    for (const client of wss.clients) {
      if (client.readyState === 1) {
        // WebSocket.OPEN
        client.send(message);
      }
    }
  } catch {
    /* WSS may not be ready */
  }
}
