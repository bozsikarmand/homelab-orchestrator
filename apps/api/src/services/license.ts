import { organizationRepository } from '../repositories/organization.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { systemConfigRepository } from '../repositories/systemConfig.js';
import { logger } from '../lib/logger.js';
import crypto from 'crypto';
import { prisma } from '../lib/prisma.js';
import { OrgPlan } from '../generated/prisma/client.js';
import { PLAN_LIMITS } from './billing.js';
import { getConfigService } from './config.js';

/**
 * Self-hosted license validation.
 *
 * License key format: base64-encoded JSON signed with HMAC-SHA256.
 * {
 *   "orgName": "Acme Corp",
 *   "plan": "PRO",
 *   "features": ["basic_deploy", "catalog", "api_keys", "mfa"],
 *   "maxServers": -1,
 *   "maxServices": -1,
 *   "issuedAt": "2024-01-01T00:00:00Z",
 *   "expiresAt": "2025-01-01T00:00:00Z"
 * }
 *
 * The key is: base64(JSON) + "." + HMAC signature
 */

const LICENSE_SECRET = process.env.LICENSE_SECRET || '';
// F-P8-003: self-hosted license integrity depends on a shared secret.
if (!LICENSE_SECRET && process.env.NODE_ENV === 'production') {
  throw new Error(
    'LICENSE_SECRET environment variable is required in production for self-hosted license validation'
  );
}
const GRACE_PERIOD_DAYS = 30;

export interface LicensePayload {
  orgName: string;
  plan: OrgPlan;
  features: string[];
  maxServers: number;
  maxServices: number;
  issuedAt: string;
  expiresAt: string;
}

export interface LicenseStatus {
  valid: boolean;
  plan: OrgPlan;
  features: string[];
  maxServers: number;
  maxServices: number;
  expiresAt: string | null;
  isExpired: boolean;
  inGracePeriod: boolean;
  daysRemaining: number | null;
  error?: string;
}

/**
 * Check if running in self-hosted mode (no Stripe).
 */
export function isSelfHosted(): boolean {
  return !process.env.STRIPE_SECRET_KEY;
}

/**
 * Generate a license key (for platform admin / license issuer).
 */
export function generateLicenseKey(payload: LicensePayload): string {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', LICENSE_SECRET).update(data).digest('base64url');

  return `${data}.${signature}`;
}

/**
 * Validate and decode a license key.
 */
export function decodeLicenseKey(key: string): LicensePayload | null {
  const parts = key.split('.');
  if (parts.length !== 2) return null;

  const [data, signature] = parts;

  const expectedSig = crypto.createHmac('sha256', LICENSE_SECRET).update(data).digest('base64url');

  // F-P8-003: use timing-safe comparison to avoid leaking HMAC bytes.
  try {
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))) {
      return null;
    }
  } catch {
    return null;
  }

  try {
    const json = Buffer.from(data, 'base64url').toString('utf-8');
    return JSON.parse(json) as LicensePayload;
  } catch {
    return null;
  }
}

/**
 * Get the current license status.
 * Reads from SystemConfig table (key: 'license_key').
 */
export async function getLicenseStatus(): Promise<LicenseStatus> {
  const defaultStatus: LicenseStatus = {
    valid: false,
    plan: 'FREE',
    features: PLAN_LIMITS.FREE.features,
    maxServers: PLAN_LIMITS.FREE.maxServers,
    maxServices: PLAN_LIMITS.FREE.maxServices,
    expiresAt: null,
    isExpired: false,
    inGracePeriod: false,
    daysRemaining: null,
  };

  // F-P8-003: read the license key via ConfigService so it is decrypted if
  // stored with the encrypted flag.
  const configService = getConfigService();
  const storedKey = await configService.getConfig<string>('license_key');

  if (!storedKey) {
    return { ...defaultStatus, error: 'No license key configured' };
  }

  const payload = decodeLicenseKey(storedKey);
  if (!payload) {
    return { ...defaultStatus, error: 'Invalid license key' };
  }

  const now = new Date();
  const expiresAt = new Date(payload.expiresAt);
  const graceEnd = new Date(expiresAt.getTime() + GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000);
  const isExpired = now > expiresAt;
  const inGracePeriod = isExpired && now <= graceEnd;
  const pastGrace = now > graceEnd;

  const msRemaining = expiresAt.getTime() - now.getTime();
  const daysRemaining = Math.ceil(msRemaining / (24 * 60 * 60 * 1000));

  if (pastGrace) {
    return {
      ...defaultStatus,
      expiresAt: payload.expiresAt,
      isExpired: true,
      inGracePeriod: false,
      daysRemaining,
      error: 'License expired beyond grace period',
    };
  }

  return {
    valid: true,
    plan: payload.plan,
    features: payload.features,
    maxServers: payload.maxServers,
    maxServices: payload.maxServices,
    expiresAt: payload.expiresAt,
    isExpired,
    inGracePeriod,
    daysRemaining: isExpired ? 0 : daysRemaining,
  };
}

/**
 * Activate a license key.
 */
export async function activateLicense(key: string): Promise<LicenseStatus> {
  const payload = decodeLicenseKey(key);
  if (!payload) {
    return {
      valid: false,
      plan: 'FREE',
      features: PLAN_LIMITS.FREE.features,
      maxServers: PLAN_LIMITS.FREE.maxServers,
      maxServices: PLAN_LIMITS.FREE.maxServices,
      expiresAt: null,
      isExpired: false,
      inGracePeriod: false,
      daysRemaining: null,
      error: 'Invalid license key',
    };
  }

  // F-P8-003: store the license key encrypted at rest.
  const configService = getConfigService();
  await configService.setConfig('license_key', key, true);

  // Update the default org's plan to match
  const orgs = await organizationRepository.findMany({ take: 1 });
  if (orgs.length > 0) {
    await organizationRepository.update({
      where: { id: orgs[0].id },
      data: { plan: payload.plan },
    });
  }

  return getLicenseStatus();
}

/**
 * Check plan enforcement: can the org add more resources?
 * Works for both SaaS (Stripe) and self-hosted (license) modes.
 */
export async function checkPlanLimit(
  orgId: string,
  resource: 'servers' | 'services'
): Promise<{ allowed: boolean; limit: number; current: number }> {
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { plan: true },
  });

  const limits = PLAN_LIMITS[org.plan];
  const max = resource === 'servers' ? limits.maxServers : limits.maxServices;

  if (max === -1) {
    return { allowed: true, limit: -1, current: 0 };
  }

  const count =
    resource === 'servers'
      ? await serverRepository.count({ where: { orgId } })
      : await serviceRepository.count({ where: { orgId } });

  return { allowed: count < max, limit: max, current: count };
}
