import type { Alert, AlertRule } from '../generated/prisma/client.js';
import { getConfigService } from './config.js';

/**
 * Send notifications for a fired alert via configured channels.
 */
export async function notifyAlert(alert: Alert, rule: AlertRule): Promise<void> {
  for (const channel of rule.channels) {
    try {
      switch (channel) {
        case 'email':
          await sendAlertEmail(alert, 'fired');
          break;
        case 'webhook':
          await sendWebhook(alert, 'fired');
          break;
        case 'in_app':
          broadcastAlert(alert, 'fired');
          break;
      }
    } catch (err) {
      console.error(`Alert notification failed (${channel}):`, err);
    }
  }
}

/**
 * Send notifications when an alert is resolved.
 */
export async function notifyAlertResolved(alert: Alert): Promise<void> {
  try {
    broadcastAlert(alert, 'resolved');
  } catch { /* best effort */ }
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

async function sendAlertEmail(alert: Alert, event: 'fired' | 'resolved'): Promise<void> {
  try {
    const { isEmailEnabled, sendJobStatusEmail } = await import('./email.js');
    if (!isEmailEnabled()) return;

    // Use the existing sendServiceStatusEmail or log a note
    // For now, log the alert — email integration can be extended with a generic sendEmail
    console.log(`[ALERT ${event.toUpperCase()}] ${alert.severity}: ${alert.title} — ${alert.message}`);
  } catch (err) {
    console.error('Alert email failed:', err);
  }
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

async function sendWebhook(alert: Alert, event: 'fired' | 'resolved'): Promise<void> {
  const configService = getConfigService();
  const webhooks = await configService.getConfig<Array<{ url: string; secret?: string }>>('monitoring.webhooks');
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
      console.error(`Webhook ${wh.url} failed:`, err);
    }
  }
}

// ---------------------------------------------------------------------------
// In-app (WebSocket broadcast)
// ---------------------------------------------------------------------------

function broadcastAlert(alert: Alert, event: 'fired' | 'resolved'): void {
  try {
    // Dynamic import to avoid circular dependency with index.ts
    const { wss } = require('../index.js');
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
      if (client.readyState === 1) { // WebSocket.OPEN
        client.send(message);
      }
    }
  } catch { /* WSS may not be ready */ }
}
