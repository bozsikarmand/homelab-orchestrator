// Restic command wrapper: repo discovery/init, password validation and the
// typed result of a backup run.
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const RESTIC_REPO = process.env.RESTIC_REPOSITORY || '/data/backups/restic';

export function getResticPassword(): string {
  const password = process.env.RESTIC_PASSWORD;
  if (!password) {
    throw new Error(
      'RESTIC_PASSWORD environment variable is required. ' +
        'Provide it via Docker secret at /run/secrets/restic_password or via the SecretsBackend loader.'
    );
  }
  return password;
}

export interface BackupResult {
  snapshotId: string;
  storagePath: string;
  sizeBytes: bigint;
}

/**
 * Run a restic command with the configured repo and password.
 */
export async function restic(
  args: string[],
  opts?: { timeout?: number; env?: Record<string, string> }
): Promise<string> {
  const env = {
    ...process.env,
    RESTIC_REPOSITORY: RESTIC_REPO,
    RESTIC_PASSWORD: getResticPassword(),
    ...opts?.env,
  };

  const { stdout } = await execFileAsync('restic', args, {
    timeout: opts?.timeout || 300000,
    env,
  });
  return stdout;
}

/**
 * Ensure the restic repository is initialized and accessible.
 *
 * Tries `restic snapshots` first — if it works, the repo is fine. If it
 * fails, distinguishes between "repo doesn't exist" (→ init) and "repo
 * exists but password is wrong / corruption" (→ throw a clear error
 * instead of naively retrying init which would fail with a confusing
 * "config file already exists" and mask the real problem).
 */
export async function ensureRepo(): Promise<void> {
  try {
    await restic(['snapshots', '--json', '--latest', '1']);
  } catch (err: any) {
    const msg = (err.stderr || err.message || '').toString();

    // If the repo literally doesn't exist yet, init it
    if (msg.includes('Is there a repository at') || msg.includes('unable to open config')) {
      await restic(['init']);
      return;
    }

    // Password mismatch / corruption — don't mask it with a useless init attempt
    if (msg.includes('ciphertext verification failed') || msg.includes('wrong password')) {
      throw new Error(
        'Restic repository exists but the password is wrong (RESTIC_PASSWORD ' +
          'does not match the password used when the repo was created). Either restore the original ' +
          'password, or delete /data/backups/restic and let the next backup run re-initialize it.'
      );
    }

    // Unknown error — surface it
    throw new Error(`Restic repository check failed: ${msg.slice(0, 300)}`);
  }
}
