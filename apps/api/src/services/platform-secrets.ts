import { randomBytes } from 'crypto';
import { existsSync, writeFileSync } from 'fs';
import { prisma } from '../lib/prisma.js';
import { reEncryptAllLocalConfigs, encrypt } from './config.js';
import { getConfigService } from './config.js';

export const PLATFORM_SECRET_KEYS = [
  'JWT_SECRET',
  'CONFIG_ENCRYPTION_KEY',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
  'RESTIC_PASSWORD',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'LICENSE_SECRET',
  'SMTP_PASS',
  'PVE_API_TOKEN',
  'MAXMIND_LICENSE_KEY',
] as const;

export type PlatformSecretKey = (typeof PLATFORM_SECRET_KEYS)[number];

const SECRET_CONFIG_KEY: Record<PlatformSecretKey, string> = {
  JWT_SECRET: 'secrets.jwt',
  CONFIG_ENCRYPTION_KEY: 'CONFIG_ENCRYPTION_KEY', // kept in env — bootstrap key for SystemConfig encryption
  POSTGRES_PASSWORD: 'secrets.postgresPassword',
  REDIS_PASSWORD: 'secrets.redisPassword',
  RESTIC_PASSWORD: 'secrets.resticPassword',
  AWS_ACCESS_KEY_ID: 'secrets.awsAccessKeyId',
  AWS_SECRET_ACCESS_KEY: 'secrets.awsSecretAccessKey',
  STRIPE_SECRET_KEY: 'secrets.stripeSecretKey',
  STRIPE_WEBHOOK_SECRET: 'secrets.stripeWebhookSecret',
  LICENSE_SECRET: 'secrets.licenseSecret',
  SMTP_PASS: 'smtp.pass',
  PVE_API_TOKEN: 'secrets.pveApiToken',
  MAXMIND_LICENSE_KEY: 'secrets.maxmindLicenseKey',
};

/** Secrets that must be encrypted with the local AES cipher so the bootstrap
 *  entrypoint loader can decrypt them before OpenBao is reachable. */
const LOCAL_AES_SECRET_KEYS: Set<PlatformSecretKey> = new Set([
  'JWT_SECRET',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
  'RESTIC_PASSWORD',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'LICENSE_SECRET',
]);

export interface PlatformSecretMetadata {
  key: PlatformSecretKey;
  name: string;
  description: string;
  restartRequired: boolean;
  generate: () => string;
  validate: (value: string) => void;
}

function generateUrlSafeToken(length = 48): string {
  return randomBytes(length)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function generateHexToken(length = 48): string {
  return randomBytes(length).toString('hex');
}

function generateJwtSecret(): string {
  return generateUrlSafeToken(64);
}

function generatePassword(length = 32): string {
  const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const lower = 'abcdefghijklmnopqrstuvwxyz';
  const digits = '0123456789';
  const special = '!@#$%^&*()-_=+[]{}<>?.';
  const all = upper + lower + digits + special;

  let password = '';
  password += upper[Math.floor(Math.random() * upper.length)];
  password += lower[Math.floor(Math.random() * lower.length)];
  password += digits[Math.floor(Math.random() * digits.length)];
  password += special[Math.floor(Math.random() * special.length)];

  for (let i = 4; i < length; i++) {
    password += all[Math.floor(Math.random() * all.length)];
  }

  return password
    .split('')
    .sort(() => Math.random() - 0.5)
    .join('');
}

export function getPlatformSecretMetadata(): PlatformSecretMetadata[] {
  return [
    {
      key: 'JWT_SECRET',
      name: 'JWT Secret',
      description:
        'Used to sign bootstrap access tokens. All existing sessions will be invalidated after restart.',
      restartRequired: true,
      generate: generateJwtSecret,
      validate: (value) => {
        if (value.length < 32) {
          throw new Error('JWT_SECRET must be at least 32 characters');
        }
      },
    },
    {
      key: 'CONFIG_ENCRYPTION_KEY',
      name: 'Config Encryption Key',
      description:
        'Local fallback key for encrypting sensitive SystemConfig values. Not used when OpenBao Transit is active.',
      restartRequired: true,
      generate: () => generateUrlSafeToken(48),
      validate: (value) => {
        if (value.length < 32) {
          throw new Error('CONFIG_ENCRYPTION_KEY must be at least 32 characters');
        }
      },
    },
    {
      key: 'POSTGRES_PASSWORD',
      name: 'PostgreSQL Password',
      description:
        'Password for the orchestrator PostgreSQL user. The DB user password is updated immediately; restart is required for the API to reconnect with the new credentials. In production the Docker secret file must also be updated before restart.',
      restartRequired: true,
      generate: generatePassword,
      validate: (value) => {
        if (value.length < 16) {
          throw new Error('POSTGRES_PASSWORD must be at least 16 characters');
        }
        if (value.includes("'") || value.includes('\\')) {
          throw new Error('POSTGRES_PASSWORD cannot contain single quotes or backslashes');
        }
      },
    },
    {
      key: 'REDIS_PASSWORD',
      name: 'Redis Password',
      description:
        'Password for the Redis/BullMQ instance. In production the Docker secret file must also be updated before restart.',
      restartRequired: true,
      generate: generatePassword,
      validate: (value) => {
        if (value.length < 16) {
          throw new Error('REDIS_PASSWORD must be at least 16 characters');
        }
      },
    },
    {
      key: 'RESTIC_PASSWORD',
      name: 'Restic Repository Password',
      description:
        'Password used to encrypt the restic backup repository. Changing this without re-initializing the repository will make existing backups unreadable.',
      restartRequired: true,
      generate: () => generateUrlSafeToken(48),
      validate: (value) => {
        if (value.length < 16) {
          throw new Error('RESTIC_PASSWORD must be at least 16 characters');
        }
      },
    },
    {
      key: 'AWS_ACCESS_KEY_ID',
      name: 'AWS Access Key ID',
      description: 'Access key ID for S3/MinIO backup storage.',
      restartRequired: true,
      generate: () => generateHexToken(20),
      validate: (value) => {
        if (value.length < 1) {
          throw new Error('AWS_ACCESS_KEY_ID cannot be empty');
        }
      },
    },
    {
      key: 'AWS_SECRET_ACCESS_KEY',
      name: 'AWS Secret Access Key',
      description: 'Secret access key for S3/MinIO backup storage.',
      restartRequired: true,
      generate: () => generateHexToken(40),
      validate: (value) => {
        if (value.length < 1) {
          throw new Error('AWS_SECRET_ACCESS_KEY cannot be empty');
        }
      },
    },
    {
      key: 'STRIPE_SECRET_KEY',
      name: 'Stripe Secret Key',
      description: 'Stripe API secret key used for billing operations.',
      restartRequired: true,
      generate: () => `sk_test_${generateHexToken(24)}`,
      validate: (value) => {
        if (!value.startsWith('sk_')) {
          throw new Error('STRIPE_SECRET_KEY must start with sk_');
        }
      },
    },
    {
      key: 'STRIPE_WEBHOOK_SECRET',
      name: 'Stripe Webhook Secret',
      description: 'Stripe webhook endpoint secret used to verify webhook signatures.',
      restartRequired: true,
      generate: () => `whsec_${generateHexToken(32)}`,
      validate: (value) => {
        if (!value.startsWith('whsec_')) {
          throw new Error('STRIPE_WEBHOOK_SECRET must start with whsec_');
        }
      },
    },
    {
      key: 'LICENSE_SECRET',
      name: 'License Signing Secret',
      description: 'Shared secret used to sign and validate license payloads.',
      restartRequired: true,
      generate: () => generateHexToken(32),
      validate: (value) => {
        if (value.length < 16) {
          throw new Error('LICENSE_SECRET must be at least 16 characters');
        }
      },
    },
    {
      key: 'SMTP_PASS',
      name: 'SMTP Password',
      description: 'Password / API key for the SMTP provider.',
      restartRequired: true,
      generate: () => generateHexToken(32),
      validate: (value) => {
        if (value.length < 1) {
          throw new Error('SMTP_PASS cannot be empty');
        }
      },
    },
    {
      key: 'PVE_API_TOKEN',
      name: 'Proxmox VE API Token',
      description: 'Proxmox VE API token used for VM provisioning.',
      restartRequired: true,
      generate: () => `orchestrator@pve!deploy=${generateHexToken(32)}`,
      validate: (value) => {
        if (value.length < 1) {
          throw new Error('PVE_API_TOKEN cannot be empty');
        }
      },
    },
    {
      key: 'MAXMIND_LICENSE_KEY',
      name: 'MaxMind License Key',
      description: 'MaxMind GeoLite2 license key for the weekly GeoIP refresh job.',
      restartRequired: true,
      generate: () => generateHexToken(24),
      validate: (value) => {
        if (value.length < 1) {
          throw new Error('MAXMIND_LICENSE_KEY cannot be empty');
        }
      },
    },
  ];
}

function getMetadata(key: PlatformSecretKey): PlatformSecretMetadata {
  const meta = getPlatformSecretMetadata().find((m) => m.key === key);
  if (!meta) {
    throw new Error(`Unknown platform secret: ${key}`);
  }
  return meta;
}

function maskValue(value: string): string {
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}****${value.slice(-4)}`;
}

async function rotatePostgresPassword(newPassword: string): Promise<void> {
  const user = process.env.POSTGRES_USER || 'orchestrator';
  if (!/^[a-zA-Z0-9_]+$/.test(user)) {
    throw new Error('Invalid PostgreSQL user name');
  }
  // Validation already rejects single quotes and backslashes.
  await prisma.$executeRawUnsafe(`ALTER ROLE "${user}" WITH PASSWORD $1`, newPassword);
}

async function setEncryptedConfig(key: string, value: string): Promise<void> {
  const encrypted = encrypt(value);
  await prisma.systemConfig.upsert({
    where: { key },
    update: { value: encrypted, encrypted: true },
    create: { key, value: encrypted, encrypted: true },
  });
}

async function updateEnvFallback(key: PlatformSecretKey, value: string): Promise<void> {
  const { updateEnvValue } = await import('../lib/env-writer.js');
  updateEnvValue(key, value);
}

async function updateDockerSecretFile(key: PlatformSecretKey, value: string): Promise<boolean> {
  const pathMap: Record<string, string> = {
    POSTGRES_PASSWORD: '/run/secrets/postgres_password',
    REDIS_PASSWORD: '/run/secrets/redis_password',
  };
  const path = pathMap[key];
  if (!path || !existsSync(path)) return false;
  try {
    writeFileSync(path, value, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export interface RotationResult {
  key: PlatformSecretKey;
  newPrefix: string;
  restartRequired: boolean;
  message: string;
}

export async function rotatePlatformSecret(
  key: PlatformSecretKey,
  newValue?: string
): Promise<RotationResult> {
  const meta = getMetadata(key);
  const value = newValue ?? meta.generate();
  meta.validate(value);

  if (key === 'POSTGRES_PASSWORD') {
    await rotatePostgresPassword(value);
  }

  if (key === 'CONFIG_ENCRYPTION_KEY') {
    await reEncryptAllLocalConfigs(value);
  }

  const extraMessages: string[] = [];

  if (key === 'CONFIG_ENCRYPTION_KEY') {
    // The config encryption key is the bootstrap key used to encrypt/decrypt
    // SystemConfig itself. It must remain available via the environment so the
    // container can start before OpenBao Transit is reachable.
    await updateEnvFallback(key, value);
  } else {
    // Store in SystemConfig with local AES so the bootstrap loader can decrypt it.
    await setEncryptedConfig(SECRET_CONFIG_KEY[key], value);

    // Keep .env in sync as a legacy fallback for local development.
    await updateEnvFallback(key, value);

    // Update Docker secret files when running in a container with writable secrets.
    // In production these are usually mounted read-only; the admin must update the
    // host secret files before restarting the container.
    const secretUpdated = await updateDockerSecretFile(key, value);
    if (!secretUpdated && (key === 'POSTGRES_PASSWORD' || key === 'REDIS_PASSWORD')) {
      extraMessages.push(
        'Update the Docker secret file on the host before restarting the container.'
      );
    }
  }

  // If SMTP_PASS changes, invalidate the runtime email cache so the new value
  // is picked up as soon as possible (full restart is still recommended).
  if (key === 'SMTP_PASS') {
    const { invalidateEmailCache } = await import('./email.js');
    await invalidateEmailCache();
  }

  // Invalidate runtime caches for secrets that are read at module load.
  if (key === 'JWT_SECRET') {
    process.env.JWT_SECRET = value;
  }
  if (key === 'RESTIC_PASSWORD') {
    process.env.RESTIC_PASSWORD = value;
  }
  if (key === 'AWS_ACCESS_KEY_ID') {
    process.env.AWS_ACCESS_KEY_ID = value;
  }
  if (key === 'AWS_SECRET_ACCESS_KEY') {
    process.env.AWS_SECRET_ACCESS_KEY = value;
  }
  if (key === 'STRIPE_SECRET_KEY' || key === 'STRIPE_WEBHOOK_SECRET') {
    process.env[key] = value;
  }
  if (key === 'LICENSE_SECRET') {
    process.env.LICENSE_SECRET = value;
  }

  const messageParts = [
    `${meta.name} rotated.`,
    meta.restartRequired ? 'API container restart is required to activate the new value.' : '',
    ...extraMessages,
  ].filter(Boolean);

  return {
    key,
    newPrefix: maskValue(value),
    restartRequired: meta.restartRequired,
    message: messageParts.join(' '),
  };
}

export interface PlatformSecretListItem {
  key: PlatformSecretKey;
  name: string;
  description: string;
  restartRequired: boolean;
  configured: boolean;
  currentPrefix: string | null;
}

export async function listPlatformSecrets(): Promise<PlatformSecretListItem[]> {
  const env = process.env;
  const configService = getConfigService();
  return Promise.all(
    getPlatformSecretMetadata().map(async (meta) => {
      let value: string | null | undefined;
      if (meta.key === 'CONFIG_ENCRYPTION_KEY') {
        value = env[meta.key];
      } else {
        value = await configService.getConfig<string>(SECRET_CONFIG_KEY[meta.key]);
        // Legacy fallback: if the secret has not been migrated to SystemConfig yet,
        // report the env value so existing deployments show a configured state.
        if (!value && LOCAL_AES_SECRET_KEYS.has(meta.key)) {
          value = env[meta.key];
        }
      }
      return {
        key: meta.key,
        name: meta.name,
        description: meta.description,
        restartRequired: meta.restartRequired,
        configured: !!value,
        currentPrefix: value ? maskValue(value) : null,
      };
    })
  );
}
