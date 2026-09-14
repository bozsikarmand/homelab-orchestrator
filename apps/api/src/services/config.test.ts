import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('../repositories/systemConfig.js', () => ({
  systemConfigRepository: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    delete: vi.fn(),
    findMany: vi.fn(),
  },
}));

vi.mock('../repositories/user.js', () => ({
  userRepository: {
    count: vi.fn(),
  },
}));

vi.mock('../lib/cache.js', () => ({
  cacheAside: vi.fn((_key: string, loader: () => Promise<unknown>) => loader()),
  cacheInvalidateTag: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(),
  },
}));

vi.mock('./openbao-factory.js', () => ({
  getOpenBaoClient: vi.fn(),
}));

import { organizationRepository } from '../repositories/organization.js';
import { systemConfigRepository } from '../repositories/systemConfig.js';
import { userRepository } from '../repositories/user.js';
import { cacheInvalidateTag } from '../lib/cache.js';
import { getOpenBaoClient } from './openbao-factory.js';
import nodemailer from 'nodemailer';
import { ConfigService, encryptAsync, decryptAsync } from './config.js';

const findUnique = systemConfigRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
const upsert = systemConfigRepository.upsert as unknown as ReturnType<typeof vi.fn>;
const del = systemConfigRepository.delete as unknown as ReturnType<typeof vi.fn>;
const findMany = systemConfigRepository.findMany as unknown as ReturnType<typeof vi.fn>;
const findOrg = organizationRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
const updateOrg = organizationRepository.update as unknown as ReturnType<typeof vi.fn>;
const countUsers = userRepository.count as unknown as ReturnType<typeof vi.fn>;
const getBao = getOpenBaoClient as unknown as ReturnType<typeof vi.fn>;
const createTransport = nodemailer.createTransport as unknown as ReturnType<typeof vi.fn>;

const service = new ConfigService();

function primeTransit(healthy = true) {
  getBao.mockResolvedValue({
    healthCheck: vi.fn().mockResolvedValue({ healthy }),
    transitEncrypt: vi.fn().mockResolvedValue('Y2lwaGVy'),
    transitDecrypt: vi.fn().mockResolvedValue('plaintext'),
  });
}

describe('config service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SECRETS_BACKEND = 'openbao';
  });

  describe('encryptAsync / decryptAsync', () => {
    it('rejects encrypting when the secrets backend is not OpenBao', async () => {
      process.env.SECRETS_BACKEND = 'bitwarden';
      await expect(encryptAsync('x')).rejects.toThrow(/OpenBao Transit is not available/);
    });

    it('prefixes transit ciphertext and strips it on decrypt', async () => {
      primeTransit();
      await expect(encryptAsync('secret')).resolves.toBe('transit:Y2lwaGVy');
      await expect(decryptAsync('transit:Y2lwaGVy')).resolves.toBe('plaintext');
      const bao = await getBao.mock.results[0].value;
      expect(bao.transitDecrypt).toHaveBeenCalledWith('Y2lwaGVy', 'config-encryption');
    });

    it('rejects legacy non-transit ciphertext', async () => {
      await expect(decryptAsync('aes:gibberish')).rejects.toThrow(/Legacy local-AES/);
    });

    it('rejects transit ciphertext when transit is unavailable', async () => {
      getBao.mockResolvedValue(null);
      await expect(decryptAsync('transit:x')).rejects.toThrow(/Transit is unavailable/);
    });
  });

  describe('getConfig', () => {
    it('returns null for unknown keys', async () => {
      findUnique.mockResolvedValue(null);
      await expect(service.getConfig('nope')).resolves.toBeNull();
    });

    it('parses JSON values and passes raw strings through', async () => {
      findUnique.mockResolvedValue({
        key: 'setup.completedSteps',
        value: '["welcome"]',
        encrypted: false,
      });
      await expect(service.getConfig('setup.completedSteps')).resolves.toEqual(['welcome']);

      findUnique.mockResolvedValue({ key: 'smtp.host', value: 'smtp.x', encrypted: false });
      await expect(service.getConfig('smtp.host')).resolves.toBe('smtp.x');
    });

    it('decrypts encrypted values and returns null when decryption fails', async () => {
      primeTransit();
      findUnique.mockResolvedValue({ key: 'smtp.pass', value: 'transit:x', encrypted: true });
      await expect(service.getConfig('smtp.pass')).resolves.toBe('plaintext');

      getBao.mockResolvedValue({
        healthCheck: vi.fn().mockResolvedValue({ healthy: true }),
        transitDecrypt: vi.fn().mockRejectedValue(new Error('unmounted')),
      });
      await expect(service.getConfig('smtp.pass')).resolves.toBeNull();
    });
  });

  describe('setConfig / deleteConfig', () => {
    it('stores strings raw and serializes objects', async () => {
      await service.setConfig('smtp.host', 'smtp.x');
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { key: 'smtp.host' },
          update: { value: 'smtp.x', encrypted: false },
        })
      );

      await service.setConfig('setup.completedSteps', ['welcome']);
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { key: 'setup.completedSteps' },
          update: { value: '["welcome"]', encrypted: false },
        })
      );
    });

    it('encrypts when requested', async () => {
      primeTransit();
      await service.setConfig('smtp.pass', 'secret', true);
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: { value: 'transit:Y2lwaGVy', encrypted: true },
        })
      );
    });

    it('swallows delete errors', async () => {
      del.mockRejectedValue(new Error('missing'));
      await expect(service.deleteConfig('k')).resolves.toBeUndefined();
      expect(del).toHaveBeenCalledWith({ where: { key: 'k' } });
    });
  });

  describe('setup status', () => {
    it('reports welcome on a fresh install', async () => {
      findUnique.mockResolvedValue(null);
      countUsers.mockResolvedValue(0);
      const status = await service.getSetupStatus();
      expect(status).toEqual({
        isComplete: false,
        currentStep: 'welcome',
        completedSteps: [],
        providers: { provider: false, email: false },
        hasAdmin: false,
      });
    });

    it('advances through the wizard steps and completes', async () => {
      const values: Record<string, unknown> = {
        'setup.completedSteps': ['welcome', 'provider', 'email'],
        'smtp.host': 'smtp.x',
      };
      findUnique.mockImplementation(async ({ where }: { where: { key: string } }) =>
        values[where.key] !== undefined
          ? { key: where.key, value: JSON.stringify(values[where.key]), encrypted: false }
          : null
      );
      countUsers.mockResolvedValue(1);
      const status = await service.getSetupStatus();
      expect(status.currentStep).toBe('admin');
      expect(status.hasAdmin).toBe(true);
      expect(status.providers).toEqual({ provider: false, email: true });

      values['setup.completedSteps'] = [
        'welcome',
        'provider',
        'email',
        'admin',
        'security',
        'backups',
      ];
      values['setup.complete'] = true;
      const done = await service.getSetupStatus();
      expect(done.isComplete).toBe(true);
      expect(done.currentStep).toBe('complete');
    });

    it('markStepComplete appends each step only once', async () => {
      let steps: string[] = ['welcome'];
      findUnique.mockImplementation(async ({ where }: { where: { key: string } }) =>
        where.key === 'setup.completedSteps'
          ? { key: where.key, value: JSON.stringify(steps), encrypted: false }
          : null
      );
      upsert.mockImplementation(async ({ update }: { update: { value: string } }) => {
        steps = JSON.parse(update.value);
      });

      await service.markStepComplete('provider');
      await service.markStepComplete('provider');
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(steps).toEqual(['welcome', 'provider']);
    });
  });

  describe('getAllConfig', () => {
    it('masks encrypted values and parses the rest', async () => {
      findMany.mockResolvedValue([
        { key: 'smtp.host', value: '"smtp.x"', encrypted: false },
        { key: 'smtp.pass', value: 'transit:x', encrypted: true },
      ]);
      await expect(service.getAllConfig()).resolves.toEqual({
        'smtp.host': 'smtp.x',
        'smtp.pass': '********',
      });
    });
  });

  describe('org settings', () => {
    it('reads, writes and invalidates the settings cache', async () => {
      findOrg.mockResolvedValue({ settings: { domain: 'acme.dev' } });
      await expect(service.getOrgSetting('org-1', 'domain')).resolves.toBe('acme.dev');
      await expect(service.getOrgSetting('org-1', 'missing')).resolves.toBeNull();

      await service.setOrgSetting('org-1', 'domain', 'new.dev');
      expect(updateOrg).toHaveBeenCalledWith({
        where: { id: 'org-1' },
        data: { settings: { domain: 'new.dev' } },
      });
      expect(cacheInvalidateTag).toHaveBeenCalledWith('org:settings');

      await service.setOrgSettings('org-1', { defaultGateway: '10.0.0.1' });
      expect(updateOrg).toHaveBeenCalledWith({
        where: { id: 'org-1' },
        data: { settings: { domain: 'new.dev', defaultGateway: '10.0.0.1' } },
      });
    });

    it('falls back to the env domain and default network', async () => {
      process.env.TRAEFIK_DOMAIN = 'fallback.dev';
      findOrg.mockResolvedValue({ settings: {} });
      await expect(service.getOrgDomain('org-1')).resolves.toBe('fallback.dev');
      await expect(service.getOrgNetwork('org-1')).resolves.toEqual({
        gateway: '',
        subnetMask: '/24',
      });

      delete process.env.TRAEFIK_DOMAIN;
      await expect(service.getOrgDomain('org-1')).resolves.toBe('');
    });
  });

  describe('testSmtpConnection', () => {
    it('verifies the transport and reports failures', async () => {
      createTransport.mockReturnValue({ verify: vi.fn().mockResolvedValue(true) });
      await expect(
        service.testSmtpConnection({ host: 'smtp.x', port: 465, from: 'f@x.dev' })
      ).resolves.toEqual({ success: true });
      expect(createTransport).toHaveBeenCalledWith(
        expect.objectContaining({ host: 'smtp.x', port: 465, secure: true, auth: undefined })
      );

      createTransport.mockReturnValue({
        verify: vi.fn().mockRejectedValue(new Error('connection refused')),
      });
      await expect(
        service.testSmtpConnection({ host: 'smtp.x', port: 587, from: 'f@x.dev' })
      ).resolves.toEqual({ success: false, error: 'connection refused' });
    });
  });
});
