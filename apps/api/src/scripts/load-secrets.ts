import { loadSecretsIntoEnv, printShellExports } from '../lib/secrets.js';

/**
 * Bootstrap secret loader for docker-entrypoint.sh.
 *
 * Reads platform secrets from encrypted SystemConfig, falls back to the
 * environment for migration, and prints shell export statements that the
 * entrypoint can eval before starting the main node process.
 */

loadSecretsIntoEnv()
  .then(() => {
    printShellExports();
    process.exit(0);
  })
  .catch((err) => {
    // eslint-disable-next-line no-console -- script stderr before logger is available
    console.error('Failed to load platform secrets:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
