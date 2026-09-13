import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(),
  },
}));

vi.mock('../lib/cache.js', () => ({
  cacheGet: vi.fn(),
  cacheSet: vi.fn().mockResolvedValue(undefined),
  cacheDel: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./config.js', () => ({
  getConfigService: vi.fn(),
}));

import nodemailer from 'nodemailer';
import { cacheGet, cacheSet, cacheDel } from '../lib/cache.js';
import { getConfigService } from './config.js';
import {
  sendPasswordResetEmail,
  sendEmail,
  isEmailEnabled,
  invalidateEmailCache,
} from './email.js';

const sendMail = vi.fn().mockResolvedValue({ messageId: '1' });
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
});
