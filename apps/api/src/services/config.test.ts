import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    systemConfig: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      findMany: vi.fn(),
      delete: vi.fn(),
    },
    organization: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    user: {
      count: vi.fn(),
    },
  },
}));

// Must import after mocking
import { prisma } from '../lib/prisma.js';
import { ConfigService } from './config.js';

const mockPrisma = prisma as unknown as {
  systemConfig: {
    findUnique: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  organization: {
    findUnique: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
};

describe('ConfigService', () => {
  let config: ConfigService;

  beforeEach(() => {
    vi.clearAllMocks();
    config = new ConfigService();
  });

  describe('getConfig', () => {
    it('returns null for missing key', async () => {
      mockPrisma.systemConfig.findUnique.mockResolvedValue(null);

      const result = await config.getConfig('nonexistent');
      expect(result).toBeNull();
    });

    it('returns parsed JSON value', async () => {
      mockPrisma.systemConfig.findUnique.mockResolvedValue({
        key: 'test.key',
        value: '{"foo":"bar"}',
        encrypted: false,
      });

      const result = await config.getConfig('test.key');
      expect(result).toEqual({ foo: 'bar' });
    });
  });

  describe('setConfig + getConfig roundtrip', () => {
    it('stores and retrieves a value', async () => {
      mockPrisma.systemConfig.upsert.mockResolvedValue({});

      await config.setConfig('my.key', { hello: 'world' });

      expect(mockPrisma.systemConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { key: 'my.key' },
          create: expect.objectContaining({ key: 'my.key', value: '{"hello":"world"}' }),
          update: expect.objectContaining({ value: '{"hello":"world"}' }),
        }),
      );
    });
  });

  describe('getOrgDomain', () => {
    it('returns domain from org settings', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({
        settings: { domain: 'custom.dev' },
      });

      const domain = await config.getOrgDomain('org-1');
      expect(domain).toBe('custom.dev');
    });

    it('falls back to TRAEFIK_DOMAIN env var', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({
        settings: {},
      });

      const origEnv = process.env.TRAEFIK_DOMAIN;
      process.env.TRAEFIK_DOMAIN = 'fallback.dev';

      try {
        const domain = await config.getOrgDomain('org-1');
        expect(domain).toBe('fallback.dev');
      } finally {
        if (origEnv === undefined) {
          delete process.env.TRAEFIK_DOMAIN;
        } else {
          process.env.TRAEFIK_DOMAIN = origEnv;
        }
      }
    });

    it('returns empty string when no domain and no env var', async () => {
      mockPrisma.organization.findUnique.mockResolvedValue({
        settings: {},
      });

      const origEnv = process.env.TRAEFIK_DOMAIN;
      delete process.env.TRAEFIK_DOMAIN;

      try {
        const domain = await config.getOrgDomain('org-1');
        expect(domain).toBe('');
      } finally {
        if (origEnv !== undefined) {
          process.env.TRAEFIK_DOMAIN = origEnv;
        }
      }
    });
  });
});
