/**
 * Canonical list of platform-level secrets.
 *
 * These values are high-sensitivity and should not live in the plaintext .env
 * file. In production they are sourced from the configured SecretsBackend at
 * container startup (see scripts/load-backend-secrets.ts) and, where mutable,
 * stored encrypted in SystemConfig via ConfigService (Transit).
 */

export const PLATFORM_SECRET_KEYS = [
  'JWT_SECRET',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
  'RESTIC_PASSWORD',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'LICENSE_SECRET',
  'API_KEY_HASH_SECRET',
  'SMTP_PASS',
  'PVE_API_TOKEN',
  'MAXMIND_LICENSE_KEY',
] as const;

export type PlatformSecretKey = (typeof PLATFORM_SECRET_KEYS)[number];

/**
 * SystemConfig keys used for mutable platform secrets.
 */
export const SECRET_CONFIG_KEY: Record<PlatformSecretKey, string> = {
  JWT_SECRET: 'secrets.jwt',
  POSTGRES_PASSWORD: 'secrets.postgresPassword',
  REDIS_PASSWORD: 'secrets.redisPassword',
  RESTIC_PASSWORD: 'secrets.resticPassword',
  AWS_ACCESS_KEY_ID: 'secrets.awsAccessKeyId',
  AWS_SECRET_ACCESS_KEY: 'secrets.awsSecretAccessKey',
  STRIPE_SECRET_KEY: 'secrets.stripeSecretKey',
  STRIPE_WEBHOOK_SECRET: 'secrets.stripeWebhookSecret',
  LICENSE_SECRET: 'secrets.licenseSecret',
  API_KEY_HASH_SECRET: 'secrets.apiKeyHashSecret',
  SMTP_PASS: 'smtp.pass',
  PVE_API_TOKEN: 'secrets.pveApiToken',
  MAXMIND_LICENSE_KEY: 'secrets.maxmindLicenseKey',
};
