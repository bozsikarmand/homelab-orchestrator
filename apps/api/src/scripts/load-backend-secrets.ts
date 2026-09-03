import { PLATFORM_SECRET_KEYS } from '../lib/platform-secret-keys.js';
import { createSecretsBackend } from '../services/secrets-backends/index.js';

/**
 * Generic bootstrap loader for platform secrets.
 *
 * Reads secrets from the backend selected by SECRETS_BACKEND (openbao, infisical,
 * bitwarden) and prints shell export statements for the entrypoint to eval.
 * Values already present in the environment are left untouched so Docker secrets
 * and explicit env vars keep precedence.
 */

function escapeShell(value: string): string {
  return value.replace(/'/g, "'\\''");
}

async function main() {
  const backend = createSecretsBackend();
  if (!backend) {
    // Explicitly disabled backend.
    process.exit(0);
  }

  for (const key of PLATFORM_SECRET_KEYS) {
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
