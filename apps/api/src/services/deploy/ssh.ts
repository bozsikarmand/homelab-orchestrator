/**
 * SSH utilities for deploy engine.
 * Handles key resolution, SSH arg construction, and post-deploy command execution.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { Provider } from '../../generated/prisma/client.js';
import type { EphemeralKeyPair } from '../ssh-keygen.js';
import { JobLogger } from '../../jobs/log.js';
import { validatePostDeployCommand, validatePostDeploySaveAs } from './post-deploy-validation.js';

const execFileAsync = promisify(execFile);

export const PROVIDER_KEY_PATH = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';

/**
 * Persistent known_hosts file inside the API container.
 * Previously UserKnownHostsFile=/dev/null was used, which disabled host key
 * verification entirely and allowed MITM attacks. Using accept-new with a
 * persistent file accepts the key on first connect (needed for freshly
 * provisioned VMs) and verifies it on every subsequent connection.
 */
export const KNOWN_HOSTS_PATH = process.env.SSH_KNOWN_HOSTS_PATH || '/home/app/.ssh/known_hosts';

/**
 * Build SSH args for connecting to a deployed VM.
 *
 * @param vmKeyPath - SSH private key that the VM's deploy user accepts (ephemeral or provider key)
 * @param jumpHost - Optional bastion/jump host (e.g. "root@192.168.1.156")
 * @param providerKeyPath - Key for the jump host (defaults to mounted provider key)
 */
/**
 * Validate and sanitize a jump host string (user@host or user@host:port).
 * Rejects anything that could inject shell metacharacters.
 */
function validateJumpHost(jumpHost: string): string {
  const match = jumpHost.match(/^([a-zA-Z0-9._-]+)@([a-zA-Z0-9._:-]+)$/);
  if (!match) {
    throw new Error(`Invalid jump host format: expected user@host, got "${jumpHost}"`);
  }
  return jumpHost;
}

export function buildSshArgs(
  vmKeyPath: string,
  jumpHost?: string,
  providerKeyPath = PROVIDER_KEY_PATH
): string[] {
  const args = [
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    `UserKnownHostsFile=${KNOWN_HOSTS_PATH}`,
    '-o',
    'ConnectTimeout=10',
    '-o',
    'BatchMode=yes',
    '-i',
    vmKeyPath,
  ];

  if (jumpHost) {
    const sanitized = validateJumpHost(jumpHost);
    args.push(
      '-o',
      `ProxyCommand=ssh -i ${providerKeyPath} -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${KNOWN_HOSTS_PATH} -W %h:%p ${sanitized}`
    );
  }

  return args;
}

/**
 * Resolve the provider (bastion) SSH key path.
 * Prefers mounted secret, falls back to key stored in workspace.
 */
export async function resolveProviderKeyPath(workspaceFallbackDir?: string): Promise<string> {
  try {
    await fs.access(PROVIDER_KEY_PATH);
    return PROVIDER_KEY_PATH;
  } catch {
    if (workspaceFallbackDir) {
      return path.join(workspaceFallbackDir, '.proxmox-ssh-key');
    }
    return PROVIDER_KEY_PATH;
  }
}

/**
 * Run postDeploy SSH commands to collect credentials from the VM.
 * Uses the ephemeral SSH key before it's destroyed.
 */
export async function runPostDeploy(
  steps: Array<
    | { type: 'ssh'; command: string; saveAs: string }
    | { type: 'wait'; seconds: number; description?: string }
    | { type: 'http'; method: string; url: string; expectStatus?: number }
  >,
  ipAddress: string,
  ephemeralKey: EphemeralKeyPair,
  provider: Provider,
  logger: JobLogger
): Promise<Record<string, string>> {
  const collected: Record<string, string> = {};
  const creds = provider.credentials as Record<string, unknown>;

  const jumpHost = creds.sshJumpHost ? String(creds.sshJumpHost) : undefined;
  const providerKey = await resolveProviderKeyPath(path.dirname(ephemeralKey.privateKeyPath));
  const sshArgs = buildSshArgs(ephemeralKey.privateKeyPath, jumpHost, providerKey);

  // Strip CIDR suffix from IP
  const ip = ipAddress.includes('/') ? ipAddress.split('/')[0] : ipAddress;

  for (const step of steps) {
    if (step.type !== 'ssh') continue;
    const sshStep = step as { type: 'ssh'; command: string; saveAs: string };

    try {
      validatePostDeployCommand(sshStep.command);
      validatePostDeploySaveAs(sshStep.saveAs);

      const { stdout } = await execFileAsync('ssh', [...sshArgs, `deploy@${ip}`, sshStep.command], {
        timeout: 30000,
      });

      const trimmed = stdout.trim();
      if (trimmed) {
        collected[sshStep.saveAs] = trimmed;
        await logger.info(`Collected: ${sshStep.saveAs}`);
      }
    } catch (err: any) {
      await logger.warn(`PostDeploy step '${sshStep.saveAs}' failed: ${err.message}`);
    }
  }

  return collected;
}

/**
 * Execute an SSH command on a deployed VM.
 */
export async function sshExec(
  args: string[],
  target: string,
  command: string,
  options?: { timeout?: number }
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('ssh', [...args, target, command], {
    timeout: options?.timeout || 30000,
  });
}
