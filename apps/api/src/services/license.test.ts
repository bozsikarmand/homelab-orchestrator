import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    organization: { findUniqueOrThrow: vi.fn() },
  },
}));

vi.mock('../repositories/server.js', () => ({
  serverRepository: { count: vi.fn() },
}));

vi.mock('../repositories/service.js', () => ({
  serviceRepository: { count: vi.fn() },
}));

vi.mock('./config.js', () => ({
  getConfigService: vi.fn(),
}));

import { prisma } from '../lib/prisma.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { getConfigService } from './config.js';
import {
  isSelfHosted,
  generateLicenseKey,
  decodeLicenseKey,
  checkPlanLimit,
  type LicensePayload,
} from './license.js';

const LICENSE_SECRET = process.env.LICENSE_SECRET;

const payload: LicensePayload = {
  orgName: 'Test Org',
  plan: 'PRO',
  features: ['backups'],
  maxServers: 10,
  maxServices: 50,
  issuedAt: '2026-01-01T00:00:00Z',
  expiresAt: '2027-01-01T00:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.LICENSE_SECRET = 'unit-test-license-secret';
});

afterEach(() => {
  if (LICENSE_SECRET === undefined) delete process.env.LICENSE_SECRET;
  else process.env.LICENSE_SECRET = LICENSE_SECRET;
});

describe('isSelfHosted', () => {
  it('is true without a Stripe key', () => {
    delete process.env.STRIPE_SECRET_KEY;
    expect(isSelfHosted()).toBe(true);
  });

  it('is false when Stripe is configured', () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    expect(isSelfHosted()).toBe(false);
    delete process.env.STRIPE_SECRET_KEY;
  });
});

describe('generateLicenseKey / decodeLicenseKey', () => {
  it('round-trips a payload', () => {
    const key = generateLicenseKey(payload);
    expect(decodeLicenseKey(key)).toEqual(payload);
  });

  it('rejects a tampered payload', () => {
    const key = generateLicenseKey(payload);
    const [data, sig] = key.split('.');
    const tampered = Buffer.from(JSON.stringify({ ...payload, plan: 'ENTERPRISE' })).toString(
      'base64url'
    );
    expect(decodeLicenseKey(`${tampered}.${sig}`)).toBeNull();
    expect(decodeLicenseKey(data)).toBeNull(); // missing signature part
  });

  it('rejects signatures validated against a different secret', async () => {
    const key = generateLicenseKey(payload);
    // LICENSE_SECRET is bound at module load — re-import under a new secret.
    process.env.LICENSE_SECRET = 'another-secret';
    vi.resetModules();
    const fresh = await import('./license.js');
    expect(fresh.decodeLicenseKey(key)).toBeNull();
    vi.resetModules();
    const restored = await import('./license.js');
    expect(restored.decodeLicenseKey(restored.generateLicenseKey(payload))).toEqual(payload);
  });

  it('rejects malformed keys without throwing', () => {
    expect(decodeLicenseKey('')).toBeNull();
    expect(decodeLicenseKey('a.b.c')).toBeNull();
    expect(decodeLicenseKey('not-base64!.sig')).toBeNull();
  });
});

describe('checkPlanLimit', () => {
  const org = (plan: string) => {
    (
      prisma.organization.findUniqueOrThrow as unknown as ReturnType<typeof vi.fn>
    ).mockResolvedValue({
      plan,
    });
  };

  it('unlimited plans are always allowed', async () => {
    org('ENTERPRISE');
    const result = await checkPlanLimit('org-1', 'servers');
    expect(result).toEqual({ allowed: true, limit: -1, current: 0 });
    expect(serverRepository.count).not.toHaveBeenCalled();
  });

  it('counts servers against the FREE plan limit and denies above it', async () => {
    org('FREE');
    (serverRepository.count as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(2);
    const result = await checkPlanLimit('org-1', 'servers');
    expect(result).toEqual({ allowed: false, limit: 1, current: 2 });
  });

  it('counts services against the plan limit', async () => {
    org('FREE');
    (serviceRepository.count as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(2);
    const result = await checkPlanLimit('org-1', 'services');
    expect(result).toEqual({ allowed: true, limit: 3, current: 2 });

    (serviceRepository.count as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(3);
    const atLimit = await checkPlanLimit('org-1', 'services');
    expect(atLimit.allowed).toBe(false);
    expect(atLimit).toMatchObject({ limit: 3, current: 3 });
  });
});
