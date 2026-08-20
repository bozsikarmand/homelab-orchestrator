import { createSecretsBackend } from '../services/secrets-backends/index.js';

/**
 * Generic bootstrap loader for platform secrets.
 *
 * Reads secrets from the backend selected by SECRETS_BACKEND (openbao, infisical,
 * bitwarden) and prints shell export statements for the entrypoint to eval.
 * Values already present in the environment are left untouched so Docker secrets
 * and explicit env vars keep precedence.
 */

const PLATFORM_SECRETS = [
  'JWT_SECRET',
  'CONFIG_ENCRYPTION_KEY',
  'LICENSE_SECRET',
  'API_KEY_HASH_SECRET',
  'SMTP_PASS',
  'MAXMIND_LICENSE_KEY',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
] as const;

function escapeShell(value: string): string {
  return value.replace(/'/g, "'\\''");
}

async function main() {
  const backend = createSecretsBackend();
  if (!backend) {
    // Explicitly disabled backend.
    process.exit(0);
  }

  for (const key of PLATFORM_SECRETS) {
    if (process.env[key]) continue;
    const value = await backend.get(key);
    if (value) {
      console.log(`export ${key}='${escapeShell(value)}'`);
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    // eslint-disable-next-line no-console -- intentional stderr before logger
    console.error('Failed to load backend secrets:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
