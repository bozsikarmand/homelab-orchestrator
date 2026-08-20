import { organizationRepository } from '../repositories/organization.js';
import { systemConfigRepository } from '../repositories/systemConfig.js';
import { userRepository } from '../repositories/user.js';
import { logger } from '../lib/logger.js';
import { cacheAside, cacheInvalidateTag } from '../lib/cache.js';
import crypto from 'crypto';

// =============================================================================
// Encryption: OpenBao Transit (production) with local AES fallback (bootstrap)
//
// - Transit engine: OpenBao handles key management, rotation, audit
// - Local AES: used during bootstrap before OpenBao is deployed
// - Format prefixes: "transit:" (Transit) or "local:" / no prefix (local AES)
// =============================================================================

const envKey = process.env.CONFIG_ENCRYPTION_KEY;

if (!envKey) {
  throw new Error(
    'CONFIG_ENCRYPTION_KEY environment variable is required. ' +
      'Generate a secure 32+ character key for encrypting sensitive configuration.'
  );
}

export const ENCRYPTION_KEY = envKey;
const TRANSIT_KEY_NAME = 'config-encryption';

// --- Transit engine helpers ---

async function getTransitClient(): Promise<{
  encrypt: (plaintext: string) => Promise<string>;
  decrypt: (ciphertext: string) => Promise<string>;
} | null> {
  // Transit encryption is an OpenBao-specific capability. When another secrets
  // backend is selected, fall back to local AES-256-GCM for SystemConfig.
  const backend = process.env.SECRETS_BACKEND || 'openbao';
  if (backend !== 'openbao') return null;

  try {
    const { getOpenBaoClient } = await import('./openbao.js');
    const bao = await getOpenBaoClient();
    if (!bao) return null;

    // Check if transit engine is mounted (cached check)
    const health = await bao.healthCheck();
    if (!health.healthy) return null;

    return {
      encrypt: async (plaintext: string): Promise<string> => {
        const b64 = Buffer.from(plaintext, 'utf8').toString('base64');
        const result = await bao.request<{ data: { ciphertext: string } }>(
          `transit/encrypt/${TRANSIT_KEY_NAME}`,
          { method: 'POST', body: { plaintext: b64 } }
        );
        return result.data.ciphertext;
      },
      decrypt: async (ciphertext: string): Promise<string> => {
        const result = await bao.request<{ data: { plaintext: string } }>(
          `transit/decrypt/${TRANSIT_KEY_NAME}`,
          { method: 'POST', body: { ciphertext } }
        );
        return Buffer.from(result.data.plaintext, 'base64').toString('utf8');
      },
    };
  } catch {
    return null;
  }
}

// --- Local AES-256-GCM (bootstrap fallback) ---

export interface LocalCipher {
  encrypt(text: string): string;
  decrypt(encryptedText: string): string;
}

export function createLocalCipher(key: string): LocalCipher {
  return {
    encrypt(text: string): string {
      const salt = crypto.randomBytes(16);
      const derived = crypto.scryptSync(key, salt, 32);
      const iv = crypto.randomBytes(16);
      const cipher = crypto.createCipheriv('aes-256-gcm', derived, iv);

      let encrypted = cipher.update(text, 'utf8', 'hex');
      encrypted += cipher.final('hex');
      const authTag = cipher.getAuthTag();

      return `local:${salt.toString('hex')}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
    },

    decrypt(encryptedText: string): string {
      const raw = encryptedText.startsWith('local:') ? encryptedText.slice(6) : encryptedText;
      const parts = raw.split(':');

      let salt: Buffer;
      let ivHex: string;
      let authTagHex: string;
      let encrypted: string;

      if (parts.length === 4) {
        [, ivHex, authTagHex, encrypted] = parts;
        salt = Buffer.from(parts[0], 'hex');
      } else {
        // Legacy format: iv:authTag:encrypted (static salt)
        [ivHex, authTagHex, encrypted] = parts;
        salt = Buffer.from('salt');
      }

      const derived = crypto.scryptSync(key, salt, 32);
      const iv = Buffer.from(ivHex, 'hex');
      const authTag = Buffer.from(authTagHex, 'hex');

      const decipher = crypto.createDecipheriv('aes-256-gcm', derived, iv);
      decipher.setAuthTag(authTag);

      let decrypted = decipher.update(encrypted, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      return decrypted;
    },
  };
}

const localCipher = createLocalCipher(ENCRYPTION_KEY);

function localEncrypt(text: string): string {
  return localCipher.encrypt(text);
}

function localDecrypt(encryptedText: string): string {
  return localCipher.decrypt(encryptedText);
}

// --- Public API: auto-selects Transit or local ---

export async function encryptAsync(text: string): Promise<string> {
  const transit = await getTransitClient();
  if (transit) {
    try {
      const ciphertext = await transit.encrypt(text);
      return `transit:${ciphertext}`;
    } catch {
      // Transit unavailable — fall through to local
    }
  }
  return localEncrypt(text);
}

export async function decryptAsync(encryptedText: string): Promise<string> {
  if (encryptedText.startsWith('transit:')) {
    const transit = await getTransitClient();
    if (transit) {
      return transit.decrypt(encryptedText.slice(8));
    }
    throw new Error('Transit-encrypted value but OpenBao Transit is unavailable');
  }
  return localDecrypt(encryptedText);
}

// Sync versions for backward compatibility (local-only, used in bootstrap)
export function encrypt(text: string): string {
  return localEncrypt(text);
}

export function decrypt(encryptedText: string): string {
  if (encryptedText.startsWith('transit:')) {
    throw new Error('Cannot decrypt Transit-encrypted value synchronously — use decryptAsync()');
  }
  return localDecrypt(encryptedText);
}

/**
 * Re-encrypt all locally encrypted SystemConfig rows with a new encryption key.
 * Throws if any Transit-encrypted rows exist — those must be rotated in OpenBao.
 */
export async function reEncryptAllLocalConfigs(newKey: string): Promise<number> {
  const transitCount = await systemConfigRepository.count({
    where: { encrypted: true, value: { startsWith: 'transit:' } },
  });

  if (transitCount > 0) {
    throw new Error(
      'Cannot rotate local CONFIG_ENCRYPTION_KEY while Transit-encrypted values exist. ' +
        'Rotate the key in OpenBao Transit instead.'
    );
  }

  const oldCipher = createLocalCipher(ENCRYPTION_KEY);
  const newCipher = createLocalCipher(newKey);

  const rows = await systemConfigRepository.findMany({ where: { encrypted: true } });
  let rotated = 0;

  for (const row of rows) {
    const plaintext = oldCipher.decrypt(row.value);
    const reEncrypted = newCipher.encrypt(plaintext);
    await systemConfigRepository.update({
      where: { id: row.id },
      data: { value: reEncrypted },
    });
    rotated++;
  }

  return rotated;
}

export interface SetupStatus {
  isComplete: boolean;
  currentStep: 'welcome' | 'provider' | 'email' | 'admin' | 'security' | 'backups' | 'complete';
  completedSteps: string[];
  providers: {
    provider: boolean;
    email: boolean;
  };
  hasAdmin: boolean;
}

export class ConfigService {
  async getConfig<T = unknown>(key: string): Promise<T | null> {
    const config = await systemConfigRepository.findUnique({ where: { key } });
    if (!config) return null;

    let value = config.value;
    if (config.encrypted) {
      try {
        value = await decryptAsync(value);
      } catch (error) {
        logger.error(`Failed to decrypt config key: ${key}`, error);
        return null;
      }
    }

    try {
      return JSON.parse(value) as T;
    } catch {
      return value as T;
    }
  }

  async setConfig(key: string, value: unknown, encrypted = false): Promise<void> {
    let stringValue = typeof value === 'string' ? value : JSON.stringify(value);
    if (encrypted) {
      stringValue = await encryptAsync(stringValue);
    }

    await systemConfigRepository.upsert({
      where: { key },
      update: { value: stringValue, encrypted },
      create: { key, value: stringValue, encrypted },
    });
  }

  async deleteConfig(key: string): Promise<void> {
    await systemConfigRepository.delete({ where: { key } }).catch(() => {});
  }

  async isSetupComplete(): Promise<boolean> {
    const complete = await this.getConfig<boolean>('setup.complete');
    return complete === true;
  }

  async getSetupStatus(): Promise<SetupStatus> {
    const isComplete = await this.isSetupComplete();
    const completedSteps = (await this.getConfig<string[]>('setup.completedSteps')) || [];

    const providerConfigured = !!(await this.getConfig('setup.provider'));
    const emailConfigured = !!(await this.getConfig('smtp.host'));

    const adminCount = await userRepository.count({
      where: { isPlatformAdmin: true },
    });

    let currentStep: SetupStatus['currentStep'] = 'welcome';
    if (isComplete) {
      currentStep = 'complete';
    } else if (!completedSteps.includes('welcome')) {
      currentStep = 'welcome';
    } else if (!completedSteps.includes('provider')) {
      currentStep = 'provider';
    } else if (!completedSteps.includes('email')) {
      currentStep = 'email';
    } else if (!completedSteps.includes('admin')) {
      currentStep = 'admin';
    } else if (!completedSteps.includes('security')) {
      currentStep = 'security';
    } else if (!completedSteps.includes('backups')) {
      currentStep = 'backups';
    } else {
      currentStep = 'complete';
    }

    return {
      isComplete,
      currentStep,
      completedSteps,
      providers: {
        provider: providerConfigured,
        email: emailConfigured,
      },
      hasAdmin: adminCount > 0,
    };
  }

  async markStepComplete(step: string): Promise<void> {
    const completedSteps = (await this.getConfig<string[]>('setup.completedSteps')) || [];
    if (!completedSteps.includes(step)) {
      completedSteps.push(step);
      await this.setConfig('setup.completedSteps', completedSteps);
    }
  }

  async completeSetup(): Promise<void> {
    await this.setConfig('setup.complete', true);
  }

  async getAllConfig(): Promise<Record<string, unknown>> {
    const configs = await systemConfigRepository.findMany();
    const result: Record<string, unknown> = {};

    for (const config of configs) {
      if (config.encrypted) {
        result[config.key] = '********';
      } else {
        try {
          result[config.key] = JSON.parse(config.value);
        } catch {
          result[config.key] = config.value;
        }
      }
    }
    return result;
  }

  // ---------------------------------------------------------------------------
  // Org-level settings (stored in Organization.settings JSON)
  // ---------------------------------------------------------------------------

  async getOrgSettings(orgId: string): Promise<Record<string, unknown>> {
    return cacheAside(
      `org:settings:${orgId}`,
      async () => {
        const org = await organizationRepository.findUnique({
          where: { id: orgId },
          select: { settings: true },
        });
        return (org?.settings as Record<string, unknown>) ?? {};
      },
      { ttlSeconds: 60, tags: ['org:settings'] }
    );
  }

  async getOrgSetting<T = unknown>(orgId: string, key: string): Promise<T | null> {
    const settings = await this.getOrgSettings(orgId);
    return (settings[key] as T) ?? null;
  }

  async setOrgSetting(orgId: string, key: string, value: unknown): Promise<void> {
    const settings = await this.getOrgSettings(orgId);
    settings[key] = value;
    await organizationRepository.update({
      where: { id: orgId },
      data: { settings: settings as object },
    });
  }

  async setOrgSettings(orgId: string, updates: Record<string, unknown>): Promise<void> {
    const settings = await this.getOrgSettings(orgId);
    Object.assign(settings, updates);
    await organizationRepository.update({
      where: { id: orgId },
      data: { settings: settings as object },
    });
    await cacheInvalidateTag('org:settings');
  }

  /**
   * Get the domain for an org. Falls back to TRAEFIK_DOMAIN env var.
   */
  async getOrgDomain(orgId: string): Promise<string> {
    const domain = await this.getOrgSetting<string>(orgId, 'domain');
    return domain || process.env.TRAEFIK_DOMAIN || '';
  }

  /**
   * Get default network config for an org (gateway, subnet mask).
   */
  async getOrgNetwork(orgId: string): Promise<{ gateway: string; subnetMask: string }> {
    const settings = await this.getOrgSettings(orgId);
    return {
      gateway: (settings.defaultGateway as string) || '',
      subnetMask: (settings.subnetMask as string) || '/24',
    };
  }

  async testSmtpConnection(config: {
    host: string;
    port: number;
    user?: string;
    password?: string;
    from: string;
    secure?: boolean;
  }): Promise<{ success: boolean; error?: string }> {
    try {
      const nodemailer = await import('nodemailer');
      const transporter = nodemailer.default.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure ?? config.port === 465,
        auth:
          config.user && config.password ? { user: config.user, pass: config.password } : undefined,
      });
      await transporter.verify();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }
}

let configService: ConfigService | null = null;

export function getConfigService(): ConfigService {
  if (!configService) {
    configService = new ConfigService();
  }
  return configService;
}
