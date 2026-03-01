import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';

const execFileAsync = promisify(execFile);

export interface EphemeralKeyPair {
  /** Full path to the private key file (mode 0o600) */
  privateKeyPath: string;
  /** Public key content (e.g. "ssh-ed25519 AAAA... deploy@homelab-orchestrator") */
  publicKey: string;
}

/**
 * Generate an ephemeral Ed25519 SSH key pair in the given directory.
 * The private key is written to disk with mode 0600.
 * The caller is responsible for deleting the files after use.
 */
export async function generateEphemeralKeyPair(dir: string): Promise<EphemeralKeyPair> {
  const keyPath = path.join(dir, '.deploy-key');

  // Remove any leftover key from a previous run
  await fs.rm(keyPath, { force: true });
  await fs.rm(keyPath + '.pub', { force: true });

  await execFileAsync('ssh-keygen', [
    '-t', 'ed25519',
    '-f', keyPath,
    '-N', '',                             // no passphrase
    '-C', 'deploy@homelab-orchestrator',  // comment
    '-q',                                 // quiet
  ]);

  // Lock down the private key
  await fs.chmod(keyPath, 0o600);

  const publicKey = (await fs.readFile(keyPath + '.pub', 'utf-8')).trim();

  return { privateKeyPath: keyPath, publicKey };
}

/**
 * Remove an ephemeral key pair from disk (private key + .pub).
 */
export async function cleanupEphemeralKeyPair(privateKeyPath: string): Promise<void> {
  await fs.rm(privateKeyPath, { force: true });
  await fs.rm(privateKeyPath + '.pub', { force: true });
}
