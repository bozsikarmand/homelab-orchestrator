import { jobRepository } from '../repositories/job.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { serviceRepository } from '../repositories/service.js';
import { userRepository } from '../repositories/user.js';
import { logger } from '../lib/logger.js';
import { cacheGet, cacheSet, cacheDel } from '../lib/cache.js';
import nodemailer from 'nodemailer';
import { getConfigService } from './config.js';
import { request as httpsRequest } from 'https';
import { request as httpRequest } from 'http';

interface EmailConfig {
  host: string;
  port: number;
  secure: boolean;
  auth?: { user: string; pass: string };
  from: string;
}

const CACHE_KEY = 'cache:email:config';
const CACHE_TTL_SECONDS = 30;

/**
 * Read SMTP configuration from SystemConfig (with Redis shared cache).
 * Falls back to process.env for bootstrap compatibility.
 */
async function getEmailConfig(): Promise<EmailConfig | null> {
  const cached = await cacheGet<EmailConfig>(CACHE_KEY);
  if (cached) return cached;

  const configService = getConfigService();
  const host = await configService.getConfig<string>('smtp.host');

  let config: EmailConfig | null = null;

  if (!host) {
    // Fallback to env vars for bootstrap / legacy compatibility
    const envHost = process.env.SMTP_HOST;
    if (!envHost) {
      await cacheSet(CACHE_KEY, null, CACHE_TTL_SECONDS);
      return null;
    }
    const port = parseInt(process.env.SMTP_PORT || '587', 10);
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    const from = process.env.SMTP_FROM || 'Homelab Orchestrator <noreply@homelab.local>';
    config = {
      host: envHost,
      port,
      secure: port === 465,
      auth: user && pass ? { user, pass } : undefined,
      from,
    };
  } else {
    const port = parseInt((await configService.getConfig<string>('smtp.port')) || '587', 10);
    const user = await configService.getConfig<string>('smtp.user');
    const pass = await configService.getConfig<string>('smtp.pass');
    const from =
      (await configService.getConfig<string>('smtp.from')) ||
      'Homelab Orchestrator <noreply@homelab.local>';

    config = {
      host,
      port,
      secure: port === 465,
      auth: user && pass ? { user, pass } : undefined,
      from,
    };
  }

  await cacheSet(CACHE_KEY, config, CACHE_TTL_SECONDS);
  return config;
}

/**
 * Invalidate the shared SMTP config cache.
 * Call this after SMTP settings are updated.
 */
export async function invalidateEmailCache(): Promise<void> {
  await cacheDel(CACHE_KEY);
}

/**
 * Synchronous bootstrap initializer — reads from process.env only.
 * Kept for backward compatibility with existing startup code.
 * The actual runtime config comes from SystemConfig via getEmailConfig().
 */

/**
 * Bootstrap initializer — primes the shared SMTP config cache from process.env.
 * Runtime code should use getEmailConfig(), which also checks SystemConfig.
 */
export async function initializeEmail(): Promise<void> {
  const config = await getEmailConfig();
  if (!config) {
    logger.log('Email notifications disabled: SMTP_HOST not configured');
    return;
  }
  logger.log(`Email notifications enabled via ${config.host}:${config.port}`);
}

export async function isEmailEnabled(): Promise<boolean> {
  const cfg = await getEmailConfig();
  return cfg !== null;
}

function createTransporter(config: EmailConfig): nodemailer.Transporter {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.auth,
    // A hung SMTP server must not block the caller for minutes (notifications
    // are fire-and-forget, but the await still stalls the code path).
    connectionTimeout: 10_000,
    socketTimeout: 15_000,
  });
}

/**
 * Send a service lifecycle notification email
 */
export async function sendServiceStatusEmail(
  serviceId: string,
  action: 'DEPLOYED' | 'DESTROYED' | 'FAILED',
  error?: string
): Promise<void> {
  const emailConfig = await getEmailConfig();
  if (!emailConfig) return;

  const transporter = createTransporter(emailConfig);

  try {
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      include: {
        org: { select: { name: true } },
        server: { select: { name: true } },
      },
    });

    if (!service) return;

    // Get org owner email
    const owner = await orgMemberRepository.findFirst({
      where: { orgId: service.orgId, role: 'OWNER' },
      include: { user: { select: { email: true, name: true } } },
    });

    if (!owner?.user?.email) return;

    const messages: Record<string, { body: string }> = {
      DEPLOYED: {
        body: `Service "${service.name}" has been deployed successfully on ${service.server.name}.`,
      },
      DESTROYED: {
        body: `Service "${service.name}" has been removed from ${service.server.name}.`,
      },
      FAILED: {
        body: `Service "${service.name}" deployment failed.${error ? ` Error: ${error}` : ''}`,
      },
    };

    const msg = messages[action];
    if (!msg) return;

    const subject = `${STATUS_EMOJI[action] || ''} Service ${action}: ${service.name}`;

    const html = buildEmailHtml(`
      <p>Hi ${escapeHtml(owner.user.name)},</p>
      <p>${escapeHtml(msg.body)}</p>
      ${detailRow('Service', escapeHtml(service.name))}
      ${detailRow('Server', escapeHtml(service.server.name))}
      ${detailRow('Organization', escapeHtml(service.org.name))}
      ${
        error
          ? `
      <div class="error-box">
        <div class="error-title">Error Details</div>
        <div class="error-message">${escapeHtml(error)}</div>
      </div>`
          : ''
      }
    `);

    const text = `Hi ${owner.user.name},\n\n${msg.body}\n\nService: ${service.name}\nServer: ${service.server.name}\nOrganization: ${service.org.name}\n${error ? `Error: ${error}\n` : ''}\nThis is an automated message from Homelab Orchestrator.`;

    await transporter.sendMail({
      from: emailConfig.from,
      to: owner.user.email,
      subject,
      text,
      html,
    });

    logger.log(`Service email sent to ${owner.user.email}: ${action}`);
  } catch (err) {
    logger.error('Failed to send service email:', err);
  }
}

// =============================================================================
// HTML template helpers
// =============================================================================

/**
 * Send a JSON POST to a webhook URL.
 */
async function webhookPost(url: string, payload: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? httpsRequest : httpRequest;
    const req = client(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'homelab-orchestrator',
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve();
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.write(JSON.stringify(payload));
    req.end();
  });
}

async function sendDiscordNotification(
  webhookUrl: string,
  title: string,
  description: string,
  color: number
): Promise<void> {
  await webhookPost(webhookUrl, {
    embeds: [{ title, description, color }],
  });
}

async function sendSlackNotification(webhookUrl: string, text: string): Promise<void> {
  await webhookPost(webhookUrl, { text });
}

async function sendTelegramNotification(chatOrUrl: string, text: string): Promise<void> {
  // Accept either a full bot URL or just a chat ID (using TELEGRAM_BOT_TOKEN env)
  let url: string;
  if (chatOrUrl.startsWith('http')) {
    url = chatOrUrl;
  } else {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) throw new Error('TELEGRAM_BOT_TOKEN not set');
    url = `https://api.telegram.org/bot${token}/sendMessage`;
  }
  await webhookPost(url, { chat_id: chatOrUrl, text, parse_mode: 'HTML' });
}

async function sendNtfyNotification(
  topicOrUrl: string,
  title: string,
  message: string,
  tags: string[]
): Promise<void> {
  let url: string;
  let headers: Record<string, string> = {};
  if (topicOrUrl.startsWith('http')) {
    url = topicOrUrl;
  } else {
    url = `https://ntfy.sh/${topicOrUrl}`;
  }
  headers['Title'] = title;
  headers['Tags'] = tags.join(',');
  await new Promise<void>((resolve, reject) => {
    const client = url.startsWith('https:') ? httpsRequest : httpRequest;
    const req = client(url, { method: 'POST', headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) resolve();
        else reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`));
      });
    });
    req.on('error', reject);
    req.write(message);
    req.end();
  });
}

/**
 * Send a job status notification to all configured channels for the triggering user.
 */
export async function sendJobStatusEmail(
  jobId: string,
  status: 'COMPLETED' | 'FAILED' | 'CANCELLED',
  error?: string
): Promise<void> {
  try {
    const job = await jobRepository.findUnique({
      where: { id: jobId },
      include: { org: { select: { name: true } } },
    });

    if (!job || !job.triggeredById) return;

    const user = await userRepository.findUnique({
      where: { id: job.triggeredById },
      include: { notificationPrefs: true },
    });

    if (!user) return;

    const prefs = user.notificationPrefs;
    const shouldNotify =
      status === 'FAILED'
        ? (prefs?.onJobFailure ?? true)
        : status === 'COMPLETED'
          ? (prefs?.onJobSuccess ?? false)
          : false;

    if (!shouldNotify) return;

    const statusText =
      status === 'COMPLETED'
        ? 'completed successfully'
        : status === 'FAILED'
          ? 'failed'
          : 'was cancelled';

    const title = `Job ${status}: ${job.type} for ${job.org.name}`;
    const textBody = [
      title,
      '',
      `Your job ${statusText}.`,
      '',
      `Status: ${status}`,
      `Job Type: ${job.type}`,
      `Organization: ${job.org.name}`,
      `Job ID: ${job.id}`,
      `Started: ${job.startedAt ? new Date(job.startedAt).toLocaleString() : 'N/A'}`,
      `Completed: ${job.completedAt ? new Date(job.completedAt).toLocaleString() : 'N/A'}`,
      error ? `\nError: ${error}` : '',
    ]
      .join('\n')
      .trim();

    const htmlBody = buildEmailHtml(`
      <p>Your job ${escapeHtml(statusText)}.</p>
      ${detailRow('Status', `<span class="status-badge status-${status.toLowerCase()}">${status}</span>`)}
      ${detailRow('Job Type', escapeHtml(job.type))}
      ${detailRow('Organization', escapeHtml(job.org.name))}
      ${detailRow('Job ID', `<span style="font-family: monospace; font-size: 12px;">${job.id}</span>`)}
      ${detailRow('Started', job.startedAt ? new Date(job.startedAt).toLocaleString() : 'N/A')}
      ${detailRow('Completed', job.completedAt ? new Date(job.completedAt).toLocaleString() : 'N/A')}
      ${
        error
          ? `
      <div class="error-box">
        <div class="error-title">Error Details</div>
        <div class="error-message">${escapeHtml(error)}</div>
      </div>`
          : ''
      }
    `);

    // Email
    if (prefs?.email ?? true) {
      const emailConfig = await getEmailConfig();
      if (emailConfig) {
        const transporter = createTransporter(emailConfig);
        await transporter.sendMail({
          from: emailConfig.from,
          to: user.email,
          subject: `${STATUS_EMOJI[status]} ${title}`,
          text: textBody,
          html: htmlBody,
        });
        logger.log(`Email notification sent to ${user.email} for job ${jobId}`);
      }
    }

    // Discord
    if (prefs?.discord) {
      const color = status === 'COMPLETED' ? 0x22c55e : status === 'FAILED' ? 0xef4444 : 0x9ca3af;
      await sendDiscordNotification(prefs.discord, title, textBody, color).catch((err) =>
        logger.error('Discord notification failed:', err.message)
      );
    }

    // Slack
    if (prefs?.slack) {
      await sendSlackNotification(prefs.slack, textBody).catch((err) =>
        logger.error('Slack notification failed:', err.message)
      );
    }

    // Telegram
    if (prefs?.telegram) {
      await sendTelegramNotification(prefs.telegram, textBody).catch((err) =>
        logger.error('Telegram notification failed:', err.message)
      );
    }

    // ntfy
    if (prefs?.ntfy) {
      const tags =
        status === 'COMPLETED'
          ? ['white_check_mark']
          : status === 'FAILED'
            ? ['x']
            : ['grey_circle'];
      await sendNtfyNotification(prefs.ntfy, title, textBody, tags).catch((err) =>
        logger.error('ntfy notification failed:', err.message)
      );
    }
  } catch (err) {
    logger.error('Failed to send job status notification:', err);
  }
}

const STATUS_EMOJI: Record<string, string> = {
  COMPLETED: '✅',
  DEPLOYED: '🚀',
  FAILED: '❌',
  CANCELLED: '⚪',
  DESTROYED: '🗑️',
};

/**
 * Send an organization invite email with a magic link.
 */
export async function sendInviteEmail(
  email: string,
  inviteUrl: string,
  orgName: string,
  inviterName?: string | null
): Promise<void> {
  const emailConfig = await getEmailConfig();
  if (!emailConfig) {
    logger.log('Invite email skipped: SMTP not configured');
    return;
  }

  const transporter = createTransporter(emailConfig);
  const inviterText = inviterName ? ` by ${inviterName}` : '';

  const subject = `You've been invited to join ${orgName}`;

  const html = buildEmailHtml(`
    <p>Hi there,</p>
    <p>You've been invited${escapeHtml(inviterText)} to join <strong>${escapeHtml(orgName)}</strong> on Homelab Orchestrator.</p>
    <p>Click the button below to accept your invitation:</p>
    <a href="${escapeHtml(inviteUrl)}" class="cta-button">Accept Invitation</a>
    <p style="margin-top: 20px; font-size: 13px; color: #6b7280;">
      Or copy and paste this link into your browser:<br>
      <span style="font-family: monospace;">${escapeHtml(inviteUrl)}</span>
    </p>
    <p style="font-size: 13px; color: #6b7280;">This invitation expires in 7 days.</p>
  `);

  const text = [
    `Hi there,`,
    ``,
    `You've been invited${inviterText} to join ${orgName} on Homelab Orchestrator.`,
    ``,
    `Accept your invitation: ${inviteUrl}`,
    ``,
    `This invitation expires in 7 days.`,
    ``,
    'This is an automated message from Homelab Orchestrator.',
  ].join('\n');

  try {
    await transporter.sendMail({
      from: emailConfig.from,
      to: email,
      subject,
      text,
      html,
    });
    logger.log(`Invite email sent to ${email} for org ${orgName}`);
  } catch (err) {
    logger.error('Failed to send invite email:', err);
  }
}

function escapeHtml(text: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };
  return text.replace(/[&<>"']/g, (c) => entities[c]);
}

function detailRow(label: string, value: string): string {
  return `<div class="detail"><div class="label">${label}</div><div class="value">${value}</div></div>`;
}

function buildEmailHtml(content: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { background: #1f2937; color: white; padding: 20px; border-radius: 8px 8px 0 0; }
    .content { background: #f9fafb; padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px; }
    .status-badge { display: inline-block; padding: 4px 12px; border-radius: 9999px; font-size: 14px; font-weight: 500; }
    .status-completed, .status-deployed { background: #d1fae5; color: #065f46; }
    .status-failed { background: #fee2e2; color: #991b1b; }
    .status-cancelled, .status-destroyed { background: #f3f4f6; color: #374151; }
    .detail { margin: 10px 0; }
    .label { color: #6b7280; font-size: 12px; text-transform: uppercase; }
    .value { font-weight: 500; }
    .error-box { background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 12px; margin-top: 16px; }
    .error-title { color: #991b1b; font-weight: 600; margin-bottom: 4px; }
    .error-message { color: #b91c1c; font-family: monospace; font-size: 14px; }
    .footer { text-align: center; margin-top: 20px; color: #9ca3af; font-size: 12px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header"><h1 style="margin: 0; font-size: 18px;">Homelab Orchestrator</h1></div>
    <div class="content">${content}</div>
    <div class="footer"><p>This is an automated message from Homelab Orchestrator.</p></div>
  </div>
</body>
</html>`.trim();
}

/**
 * Send a password reset email with a single-use HTTPS link.
 * The raw reset token is never included in the message body.
 */
export async function sendPasswordResetEmail(email: string, resetUrl: string): Promise<void> {
  const emailConfig = await getEmailConfig();
  if (!emailConfig) {
    logger.log('Password reset email skipped: SMTP not configured');
    return;
  }

  const transporter = createTransporter(emailConfig);
  const subject = 'Password reset request';

  const html = buildEmailHtml(`
    <p>Hi there,</p>
    <p>Click the button below to reset your password. This link expires in 15 minutes and can be used only once.</p>
    <a href="${escapeHtml(resetUrl)}" class="cta-button">Reset Password</a>
    <p style="margin-top: 20px; font-size: 13px; color: #6b7280;">
      Or copy and paste this link into your browser:<br>
      <span style="font-family: monospace;">${escapeHtml(resetUrl)}</span>
    </p>
    <p style="font-size: 13px; color: #6b7280;">If you did not request this, you can safely ignore this email.</p>
  `);

  const text = [
    'Hi there,',
    '',
    'Click the following link to reset your password. This link expires in 15 minutes and can be used only once:',
    '',
    resetUrl,
    '',
    'If you did not request this, you can safely ignore this email.',
    '',
    'This is an automated message from Homelab Orchestrator.',
  ].join('\n');

  try {
    await transporter.sendMail({
      from: emailConfig.from,
      to: email,
      subject,
      text,
      html,
    });
    logger.log(`Password reset email sent to ${email}`);
  } catch (err) {
    logger.error('Failed to send password reset email:', err);
  }
}

/**
 * Send a plain-text notification email to explicit recipients.
 * Used by alert notifications. No-op when email is not configured.
 */
export async function sendEmail(to: string[], subject: string, text: string): Promise<void> {
  const emailConfig = await getEmailConfig();
  if (!emailConfig || to.length === 0) return;

  const transporter = createTransporter(emailConfig);
  await transporter.sendMail({
    from: emailConfig.from,
    to: to.join(', '),
    subject,
    text,
  });
}
