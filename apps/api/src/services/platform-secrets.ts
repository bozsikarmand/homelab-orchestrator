import { randomBytes } from 'crypto';
import { prisma } from '../lib/prisma.js';
import {
  SECRET_CONFIG_KEY,
  type PlatformSecretKey,
} from '../lib/platform-secret-keys.js';
import {
  readPlatformDockerSecret,
  writePlatformDockerSecret,
} from '../lib/docker-secrets.js';
import { encryptAsync, getConfigService } from './config.js';

export { PLATFORM_SECRET_KEYS, type PlatformSecretKey } from '../lib/platform-secret-keys.js';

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
      key: 'API_KEY_HASH_SECRET',
      name: 'API Key Hash Secret',
      description:
        'Secret used to hash API keys. Must match the API_KEY_HASH_SECRET environment variable.',
      restartRequired: true,
      generate: () => generateHexToken(32),
      validate: (value) => {
        if (value.length < 32) {
          throw new Error('API_KEY_HASH_SECRET must be at least 32 characters');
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
  const encrypted = await encryptAsync(value);
  await prisma.systemConfig.upsert({
    where: { key },
    update: { value: encrypted, encrypted: true },
    create: { key, value: encrypted, encrypted: true },
  });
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

  const extraMessages: string[] = [];

  // Store mutable platform secrets encrypted via OpenBao Transit.
  await setEncryptedConfig(SECRET_CONFIG_KEY[key], value);

  // Update Docker secret files when running in a container with writable secrets.
  // In production these are usually mounted read-only; the admin must update the
  // host secret files before restarting the container.
  const secretUpdated = writePlatformDockerSecret(key, value);
  if (!secretUpdated && (key === 'POSTGRES_PASSWORD' || key === 'REDIS_PASSWORD')) {
    extraMessages.push(
      'Update the Docker secret file on the host before restarting the container.'
    );
  }

  // If SMTP_PASS changes, invalidate the runtime email cache so the new value
  // is picked up as soon as possible (full restart is still recommended).
  if (key === 'SMTP_PASS') {
    const { invalidateEmailCache } = await import('./email.js');
    await invalidateEmailCache();
  }

  // Invalidate runtime caches for secrets that are read at module load or from env.
  process.env[key] = value;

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
      // 1. Authoritative source: encrypted SystemConfig.
      let value: string | null | undefined = await configService.getConfig<string>(
        SECRET_CONFIG_KEY[meta.key]
      );
      // 2. Fallback: env var (populated by docker-entrypoint.sh from Docker
      //    secrets or the configured SecretsBackend).
      if (!value) {
        value = env[meta.key];
      }
      // 3. Fallback: Docker secret file directly.
      if (!value) {
        value = readPlatformDockerSecret(meta.key);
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
