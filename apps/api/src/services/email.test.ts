import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(),
  },
}));

const httpsRequestMock = vi.hoisted(() => vi.fn());

vi.mock('https', () => ({
  default: { request: httpsRequestMock },
  request: httpsRequestMock,
}));

vi.mock('http', () => ({
  default: { request: vi.fn() },
  request: vi.fn(),
}));

vi.mock('../lib/cache.js', () => ({
  cacheGet: vi.fn(),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./config.js', () => ({
  getConfigService: vi.fn(),
}));

vi.mock('../repositories/job.js', () => ({
  jobRepository: { findUnique: vi.fn() },
}));

vi.mock('../repositories/user.js', () => ({
  userRepository: { findUnique: vi.fn() },
}));

import nodemailer from 'nodemailer';
import { logger as moduleLogger } from '../lib/logger.js';
import { cacheGet, cacheSet, cacheDel } from '../lib/cache.js';
import { getConfigService } from './config.js';
import { jobRepository } from '../repositories/job.js';
import { userRepository } from '../repositories/user.js';
import {
  sendPasswordResetEmail,
  sendInviteEmail,
  sendJobStatusEmail,
  sendEmail,
  isEmailEnabled,
  invalidateEmailCache,
} from './email.js';

const sendMail = vi.fn().mockResolvedValue({ messageId: '1' });
const httpsRequest = httpsRequestMock;
const createTransport = nodemailer.createTransport as unknown as ReturnType<typeof vi.fn>;

const configService = {
  getConfig: vi.fn(),
};
(getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue(configService);

/** Prime the config cache as if getEmailConfig() already resolved it. */
function primeConfig(config: unknown) {
  (cacheGet as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(config);
}

describe('email service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue(configService);
    createTransport.mockReturnValue({ sendMail });
  });

  describe('sendPasswordResetEmail', () => {
    it('is a silent no-op when SMTP is not configured', async () => {
      primeConfig(null);

      await sendPasswordResetEmail('user@example.com', 'https://app/reset?token=abc');

      expect(createTransport).not.toHaveBeenCalled();
      expect(sendMail).not.toHaveBeenCalled();
    });

    it('sends the reset mail with the escaped reset URL', async () => {
      primeConfig({
        host: 'smtp.resend.com',
        port: 465,
        secure: true,
        auth: { user: 'resend', pass: 'secret' },
        from: 'Homelab <noreply@example.com>',
      });

      await sendPasswordResetEmail('user@example.com', 'https://app/reset?token=<abc>&x=1');

      expect(createTransport).toHaveBeenCalledWith(
        expect.objectContaining({ host: 'smtp.resend.com', port: 465, secure: true })
      );
      const mail = sendMail.mock.calls[0][0];
      expect(mail.to).toBe('user@example.com');
      expect(mail.subject).toBe('Password reset request');
      expect(mail.text).toContain('https://app/reset?token=<abc>&x=1');
      // HTML body must not contain the raw URL unescaped
      expect(mail.html).toContain('token=&lt;abc&gt;');
      expect(mail.html).not.toContain('token=<abc>');
    });

    it('swallows SMTP errors instead of throwing', async () => {
      primeConfig({
        host: 'smtp.resend.com',
        port: 465,
        secure: true,
        from: 'Homelab <noreply@example.com>',
      });
      sendMail.mockRejectedValueOnce(new Error('SMTP unreachable'));

      await expect(
        sendPasswordResetEmail('user@example.com', 'https://app/reset?token=abc')
      ).resolves.toBeUndefined();
    });
  });

  describe('sendEmail', () => {
    it('does nothing when not configured', async () => {
      primeConfig(null);

      await sendEmail(['a@example.com'], 'subject', 'body');

      expect(sendMail).not.toHaveBeenCalled();
    });

    it('does nothing with an empty recipient list', async () => {
      primeConfig({ host: 'h', port: 587, secure: false, from: 'f' });

      await sendEmail([], 'subject', 'body');

      expect(sendMail).not.toHaveBeenCalled();
    });

    it('joins multiple recipients into one To header', async () => {
      primeConfig({ host: 'h', port: 587, secure: false, from: 'Orchestrator <n@x.dev>' });

      await sendEmail(['a@example.com', 'b@example.com'], 'Alert', 'text body');

      expect(sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: 'Orchestrator <n@x.dev>',
          to: 'a@example.com, b@example.com',
          subject: 'Alert',
          text: 'text body',
        })
      );
    });
  });

  describe('isEmailEnabled / invalidateEmailCache', () => {
    it('reflects whether a config resolved', async () => {
      primeConfig(null);
      await expect(isEmailEnabled()).resolves.toBe(false);

      primeConfig({ host: 'h', port: 587, secure: false, from: 'f' });
      await expect(isEmailEnabled()).resolves.toBe(true);
    });

    it('deletes the shared config cache key', async () => {
      await invalidateEmailCache();
      expect(cacheDel).toHaveBeenCalledWith('cache:email:config');
    });
  });

  describe('getEmailConfig via SystemConfig', () => {
    it('falls back to process.env when SystemConfig has no smtp.host', async () => {
      (cacheGet as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      configService.getConfig.mockResolvedValue(undefined);
      const oldHost = process.env.SMTP_HOST;
      const oldPort = process.env.SMTP_PORT;
      process.env.SMTP_HOST = 'env-smtp.example.com';
      process.env.SMTP_PORT = '465';
      try {
        // isEmailEnabled resolves the config through the env fallback
        await expect(isEmailEnabled()).resolves.toBe(true);
        expect(cacheSet).toHaveBeenCalledWith(
          'cache:email:config',
          expect.objectContaining({ host: 'env-smtp.example.com', port: 465, secure: true }),
          30
        );
      } finally {
        if (oldHost === undefined) delete process.env.SMTP_HOST;
        else process.env.SMTP_HOST = oldHost;
        if (oldPort === undefined) delete process.env.SMTP_PORT;
        else process.env.SMTP_PORT = oldPort;
      }
    });

    it('builds the config from SystemConfig values when present', async () => {
      (cacheGet as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      configService.getConfig.mockImplementation(async (key: string) => {
        const values: Record<string, string> = {
          'smtp.host': 'sys-smtp.example.com',
          'smtp.port': '587',
          'smtp.user': 'resend',
          'smtp.pass': 'key',
          'smtp.from': 'Sys <noreply@x.dev>',
        };
        return values[key];
      });

      await expect(isEmailEnabled()).resolves.toBe(true);
      expect(cacheSet).toHaveBeenCalledWith(
        'cache:email:config',
        expect.objectContaining({
          host: 'sys-smtp.example.com',
          port: 587,
          secure: false,
          auth: { user: 'resend', pass: 'key' },
          from: 'Sys <noreply@x.dev>',
        }),
        30
      );
    });
  });
  describe('sendInviteEmail', () => {
    it('skips silently without SMTP config', async () => {
      await invalidateEmailCache();
      configService.getConfig.mockResolvedValue(undefined);
      primeConfig(null);
      await sendInviteEmail('inv@x.dev', 'https://app/invite?t=1', 'Acme');
      expect(createTransport).not.toHaveBeenCalled();
    });

    it('sends the invitation with the org name and inviter', async () => {
      primeConfig({
        host: 'smtp.x',
        port: 587,
        secure: false,
        auth: { user: 'u', pass: 'p' },
        from: 'F <f@x.dev>',
      });
      await sendInviteEmail('inv@x.dev', 'https://app/invite?t=1', 'Acme & Co', 'Admin');
      const mail = sendMail.mock.calls[0][0];
      expect(mail.to).toBe('inv@x.dev');
      expect(mail.subject).toBe("You've been invited to join Acme & Co");
      expect(mail.text).toContain('by Admin');
      expect(mail.html).toContain('Acme &amp; Co');
    });

    it('omits the inviter mention when not provided', async () => {
      primeConfig({
        host: 'smtp.x',
        port: 587,
        secure: false,
        auth: { user: 'u', pass: 'p' },
        from: 'F <f@x.dev>',
      });
      await sendInviteEmail('inv@x.dev', 'https://app/invite?t=1', 'Acme');
      const mail = sendMail.mock.calls[0][0];
      expect(mail.text).not.toContain(' by ');
    });
  });

  describe('sendJobStatusEmail', () => {
    const findJob = jobRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
    const findUser = userRepository.findUnique as unknown as ReturnType<typeof vi.fn>;

    function prime(
      jobOverrides: Record<string, unknown> = {},
      prefs: Record<string, unknown> | null = {}
    ) {
      findJob.mockResolvedValue({
        id: 'job-1',
        type: 'deploy-service',
        triggeredById: 'user-1',
        startedAt: new Date('2026-09-14T12:00:00Z'),
        org: { name: 'Acme' },
        ...jobOverrides,
      });
      findUser.mockResolvedValue({ id: 'user-1', email: 'u@x.dev', notificationPrefs: prefs });
    }

    it('returns early without a job or trigger user', async () => {
      findJob.mockResolvedValue(null);
      await sendJobStatusEmail('job-1', 'FAILED');
      findJob.mockResolvedValue({ id: 'job-1', triggeredById: 'user-1' });
      findUser.mockResolvedValue(null);
      await sendJobStatusEmail('job-1', 'FAILED');
      expect(createTransport).not.toHaveBeenCalled();
    });

    it('notifies on failure by default and includes the error', async () => {
      await invalidateEmailCache();
      configService.getConfig.mockResolvedValue(undefined);
      prime({}, null); // no prefs -> failure defaults to true
      primeConfig({
        host: 'smtp.x',
        port: 587,
        secure: false,
        auth: { user: 'u', pass: 'p' },
        from: 'F <f@x.dev>',
      });
      await sendJobStatusEmail('job-1', 'FAILED', 'terraform exploded');
      const mail = sendMail.mock.calls[0][0];
      expect(mail.to).toBe('u@x.dev');
      expect(mail.subject).toContain('Job FAILED: deploy-service for Acme');
      expect(mail.text).toContain('terraform exploded');
    });

    it('stays silent on success unless opted in', async () => {
      prime({}, { onJobSuccess: false });
      primeConfig({
        host: 'smtp.x',
        port: 587,
        secure: false,
        auth: { user: 'u', pass: 'p' },
        from: 'F <f@x.dev>',
      });
      await sendJobStatusEmail('job-1', 'COMPLETED');
      expect(sendMail).not.toHaveBeenCalled();

      prime({}, { onJobSuccess: true });
      await sendJobStatusEmail('job-1', 'COMPLETED');
      expect(sendMail).toHaveBeenCalled();
    });

    it('never notifies for cancelled jobs', async () => {
      prime({}, { onJobFailure: true, onJobSuccess: true });
      primeConfig({
        host: 'smtp.x',
        port: 587,
        secure: false,
        auth: { user: 'u', pass: 'p' },
        from: 'F <f@x.dev>',
      });
      await sendJobStatusEmail('job-1', 'CANCELLED');
      expect(sendMail).not.toHaveBeenCalled();
    });
  });
});

describe('sendJobStatusEmail chat channels', () => {
  const findJob = jobRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
  const findUser = userRepository.findUnique as unknown as ReturnType<typeof vi.fn>;

  interface Captured {
    url: string;
    opts: any;
    body: string;
  }

  function primeHttps() {
    const captured: Captured[] = [];
    httpsRequest.mockImplementation((url: string, opts: unknown, cb: (res: unknown) => void) => {
      const chunks: string[] = [];
      return {
        on: vi.fn(),
        write: (d: string) => chunks.push(d),
        end: () => {
          captured.push({ url, opts, body: chunks.join('') });
          cb({
            statusCode: 204,
            on: (ev: string, fn: () => void) => ev === 'end' && fn(),
          });
        },
      };
    });
    return captured;
  }

  function primeUserWithChannels(overrides: Record<string, unknown> = {}) {
    findJob.mockResolvedValue({
      id: 'job-x',
      type: 'deploy-service',
      triggeredById: 'user-1',
      startedAt: new Date(),
      completedAt: new Date(),
      org: { name: 'Acme' },
    });
    findUser.mockResolvedValue({
      id: 'user-1',
      email: 'u@x.dev',
      notificationPrefs: {
        email: false,
        discord: 'https://discord.example/webhook',
        slack: 'https://slack.example/webhook',
        telegram: 'https://api.telegram.example/bot/sendMessage',
        ntfy: 'https://ntfy.example/backups',
        ...overrides,
      },
    });
  }

  it('posts to every configured channel', async () => {
    primeConfig(null); // no SMTP
    primeUserWithChannels();
    const captured = primeHttps();
    const logger = { log: vi.fn(), error: vi.fn() };

    await sendJobStatusEmail('job-1', 'FAILED', 'it broke');

    expect(captured.map((c) => c.url)).toEqual([
      'https://discord.example/webhook',
      'https://slack.example/webhook',
      'https://api.telegram.example/bot/sendMessage',
      'https://ntfy.example/backups',
    ]);

    const [discord, slack, telegram, ntfy] = captured;
    expect(JSON.parse(discord.body).embeds[0].color).toBe(0xef4444); // FAILED red
    expect(JSON.parse(discord.body).embeds[0].title).toContain('Job FAILED');
    expect(JSON.parse(slack.body).text).toContain('it broke');
    expect(JSON.parse(telegram.body).text).toContain('it broke');
    expect(JSON.parse(telegram.body).parse_mode).toBe('HTML');

    // ntfy: raw body + headers (job status uses x/grey_circle tags, no priority)
    expect(ntfy.body).toContain('it broke');
    expect(ntfy.opts.headers.Title).toContain('Job FAILED');
    expect(ntfy.opts.headers.Tags).toBe('x');
  });

  it('logs channel errors and continues with the remaining channels', async () => {
    primeConfig(null);
    primeUserWithChannels({ discord: 'https://discord.example/bad' });
    const captured = primeHttps();
    // sendJobStatusEmail takes no logger param — channel errors go to the
    // module logger
    const errorSpy = vi.spyOn(moduleLogger, 'error').mockImplementation(() => {});

    // discord fails, the rest still fire
    httpsRequest.mockImplementationOnce(
      (url: string, opts: unknown, cb: (res: unknown) => void) => {
        const chunks: string[] = [];
        return {
          on: vi.fn(),
          write: (d: string) => chunks.push(d),
          end: () => {
            captured.push({ url, opts, body: chunks.join('') });
            cb({
              statusCode: 500,
              on: (ev: string, fn: () => void) => ev === 'end' && fn(),
            });
          },
        };
      }
    );

    await sendJobStatusEmail('job-2', 'FAILED', undefined);

    expect(errorSpy).toHaveBeenCalledWith(
      'Discord notification failed:',
      expect.stringContaining('HTTP 500')
    );
    // the remaining channels still ran
    expect(captured.map((c) => c.url)).toEqual([
      'https://discord.example/bad',
      'https://slack.example/webhook',
      'https://api.telegram.example/bot/sendMessage',
      'https://ntfy.example/backups',
    ]);
    const ntfy = captured[captured.length - 1];
    expect(ntfy.opts.headers.Tags).toBe('x'); // FAILED
  });
});
