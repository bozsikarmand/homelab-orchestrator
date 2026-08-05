import nodemailer from 'nodemailer';
import { prisma } from '../lib/prisma.js';
import { getConfigService } from './config.js';

interface EmailConfig {
  host: string;
  port: number;
  secure: boolean;
  auth?: { user: string; pass: string };
  from: string;
}

let cachedConfig: EmailConfig | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 30_000; // 30 seconds

/**
 * Read SMTP configuration from SystemConfig (with short in-memory cache).
 * Falls back to process.env for bootstrap compatibility.
 */
async function getEmailConfig(): Promise<EmailConfig | null> {
  const now = Date.now();
  if (cachedConfig && now - cachedAt < CACHE_TTL_MS) {
    return cachedConfig;
  }

  const configService = getConfigService();
  const host = await configService.getConfig<string>('smtp.host');

  if (!host) {
    // Fallback to env vars for bootstrap / legacy compatibility
    const envHost = process.env.SMTP_HOST;
    if (!envHost) {
      cachedConfig = null;
      cachedAt = now;
      return null;
    }
    const port = parseInt(process.env.SMTP_PORT || '587', 10);
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    const from = process.env.SMTP_FROM || 'Homelab Orchestrator <noreply@homelab.local>';
    cachedConfig = {
      host: envHost,
      port,
      secure: port === 465,
      auth: user && pass ? { user, pass } : undefined,
      from,
    };
    cachedAt = now;
    return cachedConfig;
  }

  const port = parseInt((await configService.getConfig<string>('smtp.port')) || '587', 10);
  const user = await configService.getConfig<string>('smtp.user');
  const pass = await configService.getConfig<string>('smtp.pass');
  const from = (await configService.getConfig<string>('smtp.from')) || 'Homelab Orchestrator <noreply@homelab.local>';

  cachedConfig = {
    host,
    port,
    secure: port === 465,
    auth: user && pass ? { user, pass } : undefined,
    from,
  };
  cachedAt = now;
  return cachedConfig;
}

/**
 * Invalidate the in-memory SMTP config cache.
 * Call this after SMTP settings are updated.
 */
export function invalidateEmailCache(): void {
  cachedConfig = null;
  cachedAt = 0;
}

/**
 * Synchronous bootstrap initializer — reads from process.env only.
 * Kept for backward compatibility with existing startup code.
 * The actual runtime config comes from SystemConfig via getEmailConfig().
 */
export function initializeEmail(): void {
  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || '587', 10);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || 'Homelab Orchestrator <noreply@homelab.local>';

  if (!host) {
    console.log('Email notifications disabled: SMTP_HOST not configured');
    return;
  }

  cachedConfig = {
    host,
    port,
    secure: port === 465,
    auth: user && pass ? { user, pass } : undefined,
    from,
  };
  cachedAt = Date.now();

  console.log(`Email notifications enabled via ${host}:${port}`);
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
  });
}

/**
 * Send a job status notification email
 */
export async function sendJobStatusEmail(
  jobId: string,
  status: 'COMPLETED' | 'FAILED' | 'CANCELLED',
  error?: string,
): Promise<void> {
  const emailConfig = await getEmailConfig();
  if (!emailConfig) return;

  const transporter = createTransporter(emailConfig);

  try {
    const job = await prisma.job.findUnique({
      where: { id: jobId },
      include: { org: { select: { name: true } } },
    });

    if (!job) return;

    // Look up the user who triggered the job
    let recipientEmail: string | null = null;
    if (job.triggeredById) {
      const user = await prisma.user.findUnique({
        where: { id: job.triggeredById },
        select: { email: true },
      });
      recipientEmail = user?.email || null;
    }

    if (!recipientEmail) return;

    const statusText =
      status === 'COMPLETED' ? 'completed successfully'
      : status === 'FAILED' ? 'failed'
      : 'was cancelled';

    const subject = `${STATUS_EMOJI[status]} Job ${status}: ${job.type} for ${job.org.name}`;

    const html = buildEmailHtml(`
      <p>Your job ${escapeHtml(statusText)}.</p>
      ${detailRow('Status', `<span class="status-badge status-${status.toLowerCase()}">${status}</span>`)}
      ${detailRow('Job Type', escapeHtml(job.type))}
      ${detailRow('Organization', escapeHtml(job.org.name))}
      ${detailRow('Job ID', `<span style="font-family: monospace; font-size: 12px;">${job.id}</span>`)}
      ${detailRow('Started', job.startedAt ? new Date(job.startedAt).toLocaleString() : 'N/A')}
      ${detailRow('Completed', job.completedAt ? new Date(job.completedAt).toLocaleString() : 'N/A')}
      ${error ? `
      <div class="error-box">
        <div class="error-title">Error Details</div>
        <div class="error-message">${escapeHtml(error)}</div>
      </div>` : ''}
    `);

    const text = [
      `Homelab Orchestrator - Job ${status}`,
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
      '',
      'This is an automated message from Homelab Orchestrator.',
    ].join('\n').trim();

    await transporter.sendMail({
      from: emailConfig.from,
      to: recipientEmail,
      subject,
      text,
      html,
    });

    console.log(`Email notification sent to ${recipientEmail} for job ${jobId}`);
  } catch (err) {
    console.error('Failed to send email notification:', err);
  }
}

/**
 * Send a service lifecycle notification email
 */
export async function sendServiceStatusEmail(
  serviceId: string,
  action: 'DEPLOYED' | 'DESTROYED' | 'FAILED',
  error?: string,
): Promise<void> {
  const emailConfig = await getEmailConfig();
  if (!emailConfig) return;

  const transporter = createTransporter(emailConfig);

  try {
    const service = await prisma.service.findUnique({
      where: { id: serviceId },
      include: {
        org: { select: { name: true } },
        server: { select: { name: true } },
      },
    });

    if (!service) return;

    // Get org owner email
    const owner = await prisma.orgMember.findFirst({
      where: { orgId: service.orgId, role: 'OWNER' },
      include: { user: { select: { email: true, name: true } } },
    });

    if (!owner?.user?.email) return;

    const messages: Record<string, { body: string }> = {
      DEPLOYED: { body: `Service "${service.name}" has been deployed successfully on ${service.server.name}.` },
      DESTROYED: { body: `Service "${service.name}" has been removed from ${service.server.name}.` },
      FAILED: { body: `Service "${service.name}" deployment failed.${error ? ` Error: ${error}` : ''}` },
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
      ${error ? `
      <div class="error-box">
        <div class="error-title">Error Details</div>
        <div class="error-message">${escapeHtml(error)}</div>
      </div>` : ''}
    `);

    const text = `Hi ${owner.user.name},\n\n${msg.body}\n\nService: ${service.name}\nServer: ${service.server.name}\nOrganization: ${service.org.name}\n${error ? `Error: ${error}\n` : ''}\nThis is an automated message from Homelab Orchestrator.`;

    await transporter.sendMail({
      from: emailConfig.from,
      to: owner.user.email,
      subject,
      text,
      html,
    });

    console.log(`Service email sent to ${owner.user.email}: ${action}`);
  } catch (err) {
    console.error('Failed to send service email:', err);
  }
}

// =============================================================================
// HTML template helpers
// =============================================================================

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
  inviterName?: string | null,
): Promise<void> {
  const emailConfig = await getEmailConfig();
  if (!emailConfig) {
    console.log('Invite email skipped: SMTP not configured');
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
    console.log(`Invite email sent to ${email} for org ${orgName}`);
  } catch (err) {
    console.error('Failed to send invite email:', err);
  }
}

function escapeHtml(text: string): string {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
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
