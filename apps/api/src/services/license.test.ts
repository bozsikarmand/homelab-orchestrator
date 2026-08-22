import { vi, describe, it, expect, beforeEach } from 'vitest';

const storedConfigs = new Map<string, { value: string; encrypted: boolean }>();
const mockUpsert = vi.fn(({ where, create, update }: any) => {
  const existing = storedConfigs.get(where.key);
  const value = update?.value ?? create.value;
  const encrypted = update?.encrypted ?? create.encrypted ?? false;
  storedConfigs.set(where.key, { value, encrypted });
  return Promise.resolve({ key: where.key, value, encrypted });
});
const mockFindUnique = vi.fn(({ where }: any) => {
  const cfg = storedConfigs.get(where.key);
  return Promise.resolve(cfg ? { key: where.key, ...cfg } : null);
});
const mockFindMany = vi.fn();
const mockUpdate = vi.fn();

vi.mock('../repositories/systemConfig.js', () => ({
  systemConfigRepository: {
    upsert: (...args: unknown[]) => mockUpsert(...args),
    findUnique: (...args: unknown[]) => mockFindUnique(...args),
  },
}));

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: {
    findMany: (...args: unknown[]) => mockFindMany(...args),
    update: (...args: unknown[]) => mockUpdate(...args),
  },
}));

vi.mock('../repositories/server.js', () => ({
  serverRepository: { count: vi.fn().mockResolvedValue(0) },
}));

vi.mock('../repositories/service.js', () => ({
  serviceRepository: { count: vi.fn().mockResolvedValue(0) },
}));

// Mock OpenBao Transit so ConfigService.encryptAsync/decryptAsync work in tests.
vi.mock('./openbao-factory.js', () => ({
  getOpenBaoClient: vi.fn().mockResolvedValue({
    healthCheck: vi.fn().mockResolvedValue({ healthy: true }),
    transitEncrypt: vi.fn().mockImplementation(async (plaintext: string) => {
      const blob = Buffer.from(plaintext, 'utf8').toString('base64url');
      return `v1:test:${blob}`;
    }),
    transitDecrypt: vi.fn().mockImplementation(async (ciphertext: string) => {
      const blob = ciphertext.replace(/^v1:test:/, '');
      return Buffer.from(blob, 'base64url').toString('utf8');
    }),
  }),
}));

import {
  generateLicenseKey,
  decodeLicenseKey,
  activateLicense,
  getLicenseStatus,
} from './license.js';

describe('License (F-P8-003)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storedConfigs.clear();
    process.env.LICENSE_SECRET = 'test-license-secret-32-chars-long!';
  });

  it('round-trips a generated license key', () => {
    const payload = {
      orgName: 'Acme',
      plan: 'PRO' as const,
      features: ['basic_deploy'],
      maxServers: 10,
      maxServices: 20,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    };
    const key = generateLicenseKey(payload);
    const decoded = decodeLicenseKey(key);
    expect(decoded).toMatchObject(payload);
  });

  it('rejects a tampered license key', () => {
    const payload = {
      orgName: 'Acme',
      plan: 'PRO' as const,
      features: ['basic_deploy'],
      maxServers: 10,
      maxServices: 20,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    };
    const key = generateLicenseKey(payload);
    const tampered = key.slice(0, -5) + 'XXXXX';
    expect(decodeLicenseKey(tampered)).toBeNull();
  });

  it('activateLicense stores the key encrypted and updates the default org', async () => {
    mockFindMany.mockResolvedValue([{ id: 'org-1', plan: 'FREE' }]);
    mockUpdate.mockResolvedValue({ id: 'org-1', plan: 'PRO' });

    const payload = {
      orgName: 'Acme',
      plan: 'PRO' as const,
      features: ['basic_deploy'],
      maxServers: -1,
      maxServices: -1,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    };
    const key = generateLicenseKey(payload);

    const status = await activateLicense(key);
    expect(status.valid).toBe(true);
    expect(status.plan).toBe('PRO');

    // The stored value should be an encrypted blob, not the raw key.
    const storedValue = mockUpsert.mock.calls[0][0].create.value;
    expect(storedValue).not.toBe(key);
    expect(typeof storedValue).toBe('string');
    expect(storedValue.length).toBeGreaterThan(0);
  });

  it('getLicenseStatus decrypts and validates the stored license key', async () => {
    const payload = {
      orgName: 'Acme',
      plan: 'PRO' as const,
      features: ['basic_deploy'],
      maxServers: -1,
      maxServices: -1,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    };
    const key = generateLicenseKey(payload);

    // Simulate encrypted storage via ConfigService (encryptAsync).
    const { encryptAsync } = await import('./config.js');
    const encrypted = await encryptAsync(key);
    mockFindUnique.mockResolvedValue({ key: 'license_key', value: encrypted, encrypted: true });

    const status = await getLicenseStatus();
    expect(status.valid).toBe(true);
    expect(status.plan).toBe('PRO');
  });
});
