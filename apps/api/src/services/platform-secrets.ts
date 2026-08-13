import { randomBytes } from 'crypto';
import { prisma } from '../lib/prisma.js';
import { readEnvFile, updateEnvValue } from '../lib/env-writer.js';
import { reEncryptAllLocalConfigs } from './config.js';

export const PLATFORM_SECRET_KEYS = [
  'JWT_SECRET',
  'CONFIG_ENCRYPTION_KEY',
  'POSTGRES_PASSWORD',
  'SMTP_PASS',
  'PVE_API_TOKEN',
  'MAXMIND_LICENSE_KEY',
  'SCRIPT_API_TOKEN',
] as const;

export type PlatformSecretKey = (typeof PLATFORM_SECRET_KEYS)[number];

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
      description: 'Used to sign bootstrap access tokens. All existing sessions will be invalidated after restart.',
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
      description: 'Local fallback key for encrypting sensitive SystemConfig values. Not used when OpenBao Transit is active.',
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
      description: 'Password for the orchestrator PostgreSQL user. The DB user password is updated immediately; restart is required for the API to reconnect with the new credentials.',
      restartRequired: true,
      generate: generatePassword,
      validate: (value) => {
        if (value.length < 16) {
          throw new Error('POSTGRES_PASSWORD must be at least 16 characters');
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
    {
      key: 'SCRIPT_API_TOKEN',
      name: 'Script API Token',
      description: 'Shared secret for script-authenticated OpenBao proxy endpoints.',
      restartRequired: true,
      generate: () => generateHexToken(48),
      validate: (value) => {
        if (value.length < 32) {
          throw new Error('SCRIPT_API_TOKEN must be at least 32 characters');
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
  // PostgreSQL does not support bind parameters for ALTER USER ... PASSWORD,
  // so we reject dangerous characters and then apply defence-in-depth escaping.
  if (newPassword.includes("'") || newPassword.includes('\\')) {
    throw new Error('PostgreSQL password cannot contain single quotes or backslashes');
  }
  const escaped = newPassword.replace(/'/g, "''");
  await prisma.$executeRawUnsafe(`ALTER USER "${user}" WITH PASSWORD '${escaped}'`);
}

export interface RotationResult {
  key: PlatformSecretKey;
  newPrefix: string;
  restartRequired: boolean;
  message: string;
}

export async function rotatePlatformSecret(
  key: PlatformSecretKey,
  newValue?: string,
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

  updateEnvValue(key, value);

  // If SMTP_PASS changes, invalidate the runtime email cache so the new value
  // is picked up as soon as possible (full restart is still recommended).
  if (key === 'SMTP_PASS') {
    const { invalidateEmailCache } = await import('./email.js');
    invalidateEmailCache();
  }

  return {
    key,
    newPrefix: maskValue(value),
    restartRequired: meta.restartRequired,
    message: `${meta.name} rotated. ${meta.restartRequired ? 'API container restart is required to activate the new value.' : ''}`,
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

export function listPlatformSecrets(): PlatformSecretListItem[] {
  const env = readEnvFile();
  return getPlatformSecretMetadata().map((meta) => {
    const value = env[meta.key] ?? process.env[meta.key];
    return {
      key: meta.key,
      name: meta.name,
      description: meta.description,
      restartRequired: meta.restartRequired,
      configured: !!value,
      currentPrefix: value ? maskValue(value) : null,
    };
  });
}
