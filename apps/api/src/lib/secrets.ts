import { readFileSync, existsSync } from 'fs';
import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';

// =============================================================================
// Platform secret registry and bootstrap loader (F-P2d-006)
//
// Goal: keep high-sensitivity secrets out of the plaintext .env file. The only
// secrets that must remain available to the host/container bootstrap are the
// PostgreSQL password (needed to connect to SystemConfig) and the config
// encryption key (needed to decrypt locally-encrypted SystemConfig values).
// Everything else is stored in encrypted SystemConfig and injected into the
// process environment by the docker-entrypoint.sh loader before the main app
// starts.
//
// Storage format:
// - Bootstrap-needed values are encrypted with the local AES-256-GCM cipher
//   (same algorithm as config.ts) so they can be decrypted without OpenBao.
// - Values encrypted with OpenBao Transit are NOT supported here because the
//   secrets manager may not be reachable during early startup.
// =============================================================================

export const PLATFORM_SECRET_KEYS = [
  'JWT_SECRET',
  'CONFIG_ENCRYPTION_KEY',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
  'DATABASE_URL',
  'REDIS_URL',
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

export const SECRET_CONFIG_KEY: Record<PlatformSecretKey, string> = {
  JWT_SECRET: 'secrets.jwt',
  CONFIG_ENCRYPTION_KEY: 'CONFIG_ENCRYPTION_KEY',
  POSTGRES_PASSWORD: 'secrets.postgresPassword',
  REDIS_PASSWORD: 'secrets.redisPassword',
  DATABASE_URL: 'secrets.databaseUrl',
  REDIS_URL: 'secrets.redisUrl',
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

/** Secrets that the entrypoint loader reads from SystemConfig before node starts. */
const SYSTEMCONFIG_SECRETS: PlatformSecretKey[] = [
  'JWT_SECRET',
  'RESTIC_PASSWORD',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'LICENSE_SECRET',
  'SMTP_PASS',
  'PVE_API_TOKEN',
  'MAXMIND_LICENSE_KEY',
];

/** Secrets that are safe to store in SystemConfig using local AES (bootstrap-safe). */
const LOCAL_AES_SECRETS: Set<PlatformSecretKey> = new Set([
  'JWT_SECRET',
  'RESTIC_PASSWORD',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'LICENSE_SECRET',
  'SMTP_PASS',
  'PVE_API_TOKEN',
  'MAXMIND_LICENSE_KEY',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
  'DATABASE_URL',
  'REDIS_URL',
]);

interface BootstrapDbConfig {
  user: string;
  password: string;
  host: string;
  port: number;
  db: string;
  sslMode: string;
}

export function getBootstrapDbConfig(): BootstrapDbConfig {
  return {
    user: process.env.POSTGRES_USER || 'orchestrator',
    password: process.env.POSTGRES_PASSWORD || '',
    host: process.env.POSTGRES_HOST || 'localhost',
    port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
    db: process.env.POSTGRES_DB || 'homelab_orchestrator',
    sslMode:
      process.env.DATABASE_SSL_MODE ||
      (process.env.NODE_ENV === 'production' ? 'require' : 'disable'),
  };
}

export function buildDatabaseUrl(config: BootstrapDbConfig): string {
  const encodedPw = encodeURIComponent(config.password);
  let url = `postgresql://${config.user}:${encodedPw}@${config.host}:${config.port}/${config.db}`;
  if (!url.includes('sslmode=')) {
    url += `${url.includes('?') ? '&' : '?'}sslmode=${config.sslMode}`;
  }
  return url;
}

export function buildRedisUrl(password: string, host = 'redis', port = 6379): string {
  const encodedPw = encodeURIComponent(password);
  return `redis://:${encodedPw}@${host}:${port}`;
}

function readDockerSecret(envKey: string, path: string): void {
  if (process.env[envKey]) return;
  if (!existsSync(path)) return;
  try {
    const value = readFileSync(path, 'utf8').trim();
    if (value) {
      process.env[envKey] = value;
    }
  } catch {
    // ignore — env value or other source will be used
  }
}

function readBootstrapDockerSecrets(): void {
  readDockerSecret('POSTGRES_PASSWORD', '/run/secrets/postgres_password');
  readDockerSecret('REDIS_PASSWORD', '/run/secrets/redis_password');
}

let bootstrapPrisma: PrismaClient | null = null;

async function getBootstrapPrisma(): Promise<PrismaClient> {
  if (bootstrapPrisma) return bootstrapPrisma;

  const config = getBootstrapDbConfig();
  if (!config.password) {
    throw new Error(
      'POSTGRES_PASSWORD is required to bootstrap secret loading. ' +
        'Provide it via environment or Docker secret at /run/secrets/postgres_password.'
    );
  }

  process.env.DATABASE_URL = buildDatabaseUrl(config);

  const adapter = new PrismaPg({
    connectionString: process.env.DATABASE_URL,
    max: 2,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 5000,
  });

  bootstrapPrisma = new PrismaClient({ adapter });
  return bootstrapPrisma;
}

async function getLocalCipher() {
  const key = process.env.CONFIG_ENCRYPTION_KEY;
  if (!key) {
    throw new Error('CONFIG_ENCRYPTION_KEY is required to decrypt bootstrap secrets');
  }
  const { createLocalCipher } = await import('../services/config.js');
  return createLocalCipher(key);
}

async function getSystemConfigValue(key: string): Promise<string | null> {
  const prisma = await getBootstrapPrisma();
  const row = await prisma.systemConfig.findUnique({ where: { key } });
  if (!row) return null;

  let value = row.value;
  if (row.encrypted) {
    if (value.startsWith('transit:')) {
      throw new Error(
        `Cannot decrypt Transit-encrypted SystemConfig key "${key}" during bootstrap. ` +
          `Bootstrap secrets must be stored with local AES encryption.`
      );
    }
    const cipher = await getLocalCipher();
    value = cipher.decrypt(value);
  }
  return value;
}

async function setSystemConfigValue(
  key: string,
  value: string,
  encrypted: boolean
): Promise<void> {
  const prisma = await getBootstrapPrisma();
  let storedValue = value;
  if (encrypted) {
    const cipher = await getLocalCipher();
    storedValue = cipher.encrypt(value);
  }
  await prisma.systemConfig.upsert({
    where: { key },
    update: { value: storedValue, encrypted },
    create: { key, value: storedValue, encrypted },
  });
}

/**
 * Resolve a platform secret. Reads from encrypted SystemConfig first, then
 * falls back to the environment. Returns null when neither source has a value.
 */
export async function resolveSecret(key: PlatformSecretKey): Promise<string | null> {
  if (key === 'CONFIG_ENCRYPTION_KEY') {
    return process.env.CONFIG_ENCRYPTION_KEY || null;
  }

  await getBootstrapPrisma();
  const value = await getSystemConfigValue(SECRET_CONFIG_KEY[key]);
  if (value) return value;
  return process.env[key] || null;
}

/**
 * Store a platform secret in encrypted SystemConfig.
 * Bootstrap-needed secrets are encrypted with the local AES cipher so they can
 * be decrypted before OpenBao is reachable.
 */
export async function setSecret(key: PlatformSecretKey, value: string): Promise<void> {
  if (key === 'CONFIG_ENCRYPTION_KEY') {
    throw new Error('CONFIG_ENCRYPTION_KEY cannot be stored in SystemConfig');
  }
  await getBootstrapPrisma();
  const useLocalAes = LOCAL_AES_SECRETS.has(key);
  await setSystemConfigValue(SECRET_CONFIG_KEY[key], value, useLocalAes);
}

/**
 * Copy platform secrets from the environment into encrypted SystemConfig when
 * they are missing. This helps migrate existing deployments that still keep
 * secrets in .env.
 */
export async function seedEnvSecretsIntoSystemConfig(): Promise<void> {
  await getBootstrapPrisma();
  for (const key of SYSTEMCONFIG_SECRETS) {
    const envValue = process.env[key];
    if (!envValue) continue;
    const existing = await getSystemConfigValue(SECRET_CONFIG_KEY[key]);
    if (!existing) {
      await setSecret(key, envValue);
    }
  }
}

/**
 * Load platform secrets from SystemConfig into process.env. This is called by
 * docker-entrypoint.sh before the main app starts, so module-level env reads
 * (e.g. in jwt.ts, backup.ts) see the migrated values.
 *
 * If a secret is not yet in SystemConfig but exists in the environment, it is
 * seeded into SystemConfig for the next start.
 */
export async function loadSecretsIntoEnv(): Promise<void> {
  readBootstrapDockerSecrets();

  const config = getBootstrapDbConfig();
  if (config.password && !process.env.DATABASE_URL) {
    process.env.DATABASE_URL = buildDatabaseUrl(config);
  }
  if (process.env.REDIS_PASSWORD && !process.env.REDIS_URL) {
    process.env.REDIS_URL = buildRedisUrl(process.env.REDIS_PASSWORD);
  }

  const prisma = await getBootstrapPrisma();
  try {
    for (const key of SYSTEMCONFIG_SECRETS) {
      const envValue = process.env[key];
      const storedValue = await getSystemConfigValue(SECRET_CONFIG_KEY[key]);
      if (storedValue) {
        process.env[key] = storedValue;
      } else if (envValue) {
        await setSecret(key, envValue);
      }
    }
  } finally {
    await prisma.$disconnect();
    bootstrapPrisma = null;
  }
}

/**
 * Print shell export statements for secrets that have been loaded into env.
 * Used by docker-entrypoint.sh: eval "$(node dist/scripts/load-secrets.js)".
 */
export function printShellExports(keys: PlatformSecretKey[] = SYSTEMCONFIG_SECRETS): void {
  for (const key of keys) {
    const value = process.env[key];
    if (value === undefined) continue;
    // Single-quote escaping: replace ' with '\''
    const escaped = value.replace(/'/g, "'\\''");
    // eslint-disable-next-line no-console -- intentional stdout for shell eval
    console.log(`export ${key}='${escaped}'`);
  }
}
