import { organizationRepository } from '../repositories/organization.js';
import { systemConfigRepository } from '../repositories/systemConfig.js';
import { userRepository } from '../repositories/user.js';
import { logger } from '../lib/logger.js';
import { cacheAside, cacheInvalidateTag } from '../lib/cache.js';

// =============================================================================
// Encryption: OpenBao Transit only
//
// Local AES fallback has been removed. All encrypted SystemConfig values are
// stored via OpenBao Transit. The OpenBao client factory is loaded lazily to
// avoid the config.ts ↔ openbao.ts circular dependency.
// =============================================================================

const TRANSIT_KEY_NAME = 'config-encryption';

// --- Transit engine helpers ---

async function getTransitClient(): Promise<{
  encrypt: (plaintext: string) => Promise<string>;
  decrypt: (ciphertext: string) => Promise<string>;
} | null> {
  // Transit encryption is an OpenBao-specific capability. When another secrets
  // backend is selected, encrypted SystemConfig values cannot be managed.
  const backend = process.env.SECRETS_BACKEND || 'openbao';
  if (backend !== 'openbao') return null;

  try {
    const { getOpenBaoClient } = await import('./openbao-factory.js');
    const bao = await getOpenBaoClient();
    if (!bao) return null;

    // Check if transit engine is mounted (cached check)
    const health = await bao.healthCheck();
    if (!health.healthy) return null;

    return {
      encrypt: (plaintext: string) => bao.transitEncrypt(plaintext, TRANSIT_KEY_NAME),
      decrypt: (ciphertext: string) => bao.transitDecrypt(ciphertext, TRANSIT_KEY_NAME),
    };
  } catch {
    return null;
  }
}

// --- Public API: Transit only ---

export async function encryptAsync(text: string): Promise<string> {
  const transit = await getTransitClient();
  if (!transit) {
    throw new Error(
      'OpenBao Transit is not available. Encrypted SystemConfig values require a reachable OpenBao instance with the Transit engine mounted.'
    );
  }
  const ciphertext = await transit.encrypt(text);
  return `transit:${ciphertext}`;
}

export async function decryptAsync(encryptedText: string): Promise<string> {
  if (!encryptedText.startsWith('transit:')) {
    throw new Error(
      'Legacy local-AES encrypted values are no longer supported. Migrate to OpenBao Transit encryption.'
    );
  }
  const transit = await getTransitClient();
  if (!transit) {
    throw new Error('Transit-encrypted value but OpenBao Transit is unavailable');
  }
  return transit.decrypt(encryptedText.slice(8));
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
    // Invalidate the org:settings cache — without this the singular setter
    // left readers seeing stale values for up to the 60s TTL (unlike
    // setOrgSettings, which already invalidated).
    await cacheInvalidateTag('org:settings');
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
