import { existsSync, readFileSync, writeFileSync } from 'fs';

const DOCKER_SECRET_DIR = process.env.DOCKER_SECRET_DIR || '/run/secrets';

/**
 * Map platform secret keys to their Docker secret file names.
 *
 * These names match the keys used by the bootstrap scripts and the OpenBao
 * loader in apps/api/docker-entrypoint.sh.
 */
/**
 * Only imported dynamically by docker-secrets.test.ts (vi.resetModules
 * isolation) — knip cannot trace that usage, hence @knipignore.
 * @knipignore
 */
export const DOCKER_SECRET_FILE_NAMES: Partial<Record<string, string>> = {
  POSTGRES_PASSWORD: 'postgres_password',
  REDIS_PASSWORD: 'redis_password',
  JWT_SECRET: 'jwt_secret',
  RESTIC_PASSWORD: 'restic_password',
  AWS_ACCESS_KEY_ID: 'aws_access_key_id',
  AWS_SECRET_ACCESS_KEY: 'aws_secret_access_key',
  STRIPE_SECRET_KEY: 'stripe_secret_key',
  STRIPE_WEBHOOK_SECRET: 'stripe_webhook_secret',
  LICENSE_SECRET: 'license_secret',
  API_KEY_HASH_SECRET: 'api_key_hash_secret',
  SMTP_PASS: 'smtp_pass',
  PVE_API_TOKEN: 'proxmox_token_secret',
  MAXMIND_LICENSE_KEY: 'maxmind_license_key',
};

/**
 * Read a Docker secret file if it exists.
 * Returns undefined if the file is missing or cannot be read.
 * Only imported dynamically by docker-secrets.test.ts — @knipignore.
 * @knipignore
 */
export function readDockerSecret(name: string): string | undefined {
  const path = `${DOCKER_SECRET_DIR}/${name}`;
  if (!existsSync(path)) return undefined;
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return undefined;
  }
}

/**
 * Write a value to a Docker secret file.
 *
 * In production containers secret files are usually mounted read-only; writes
 * will silently fail in that case. This is used by rotation/migration helpers
 * that run on the host or in a writable context.
 *
 * Returns true if the file was written, false otherwise.
 * Only imported dynamically by docker-secrets.test.ts — @knipignore.
 * @knipignore
 */
export function writeDockerSecret(name: string, value: string): boolean {
  const path = `${DOCKER_SECRET_DIR}/${name}`;
  try {
    writeFileSync(path, value, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Convenience helper: read the Docker secret for a platform secret key.
 */
export function readPlatformDockerSecret(key: string): string | undefined {
  const fileName = DOCKER_SECRET_FILE_NAMES[key];
  if (!fileName) return undefined;
  return readDockerSecret(fileName);
}

/**
 * Convenience helper: write the Docker secret for a platform secret key.
 */
export function writePlatformDockerSecret(key: string, value: string): boolean {
  const fileName = DOCKER_SECRET_FILE_NAMES[key];
  if (!fileName) return false;
  return writeDockerSecret(fileName, value);
}
