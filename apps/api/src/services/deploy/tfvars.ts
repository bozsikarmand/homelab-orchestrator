/**
 * Terraform variable assembly for the deploy engine.
 *
 * Runs after config resolution and before `terraform init`: builds the tfvars
 * from the effective service config, pre-creates on-VM agent credentials so
 * Terraform can install the agent, injects the bastion key path, merges
 * pinned versions from versions.json, and applies the blue-green / canary
 * deployment strategy.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { Service, Provider } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import type { EphemeralKeyPair } from '../ssh-keygen.js';
import { JobLogger } from '../../jobs/log.js';
import { buildTfVars } from './terraform.js';
import { injectAgentCredentialsIntoTfVars } from './secrets.js';

const execFileAsync = promisify(execFile);

/**
 * Inject blue-green / canary deployment strategy variables into Terraform vars.
 * Exported for unit testing.
 */
export function applyDeploymentStrategy(
  tfvars: Record<string, unknown>,
  service: Pick<Service, 'deploymentMode' | 'activeColor' | 'canaryWeight'>
): void {
  if (service.deploymentMode && service.deploymentMode !== 'standard') {
    tfvars['deployment_mode'] = service.deploymentMode;
    if (service.activeColor) {
      tfvars['active_color'] = service.activeColor;
    }
    if (service.deploymentMode === 'canary' && service.canaryWeight !== null) {
      tfvars['canary_weight'] = service.canaryWeight;
    }
  }
}

export async function buildDeployTfVars(
  service: Service,
  definition: ServiceDefinition,
  provider: Provider,
  serviceConfig: Record<string, unknown>,
  orgSettings: Record<string, unknown>,
  ephemeralKeys: Map<string, EphemeralKeyPair>,
  workspacePath: string,
  logger: JobLogger
): Promise<Record<string, unknown>> {
  await logger.info('Generating terraform variables...');
  const tfvars = await buildTfVars(
    definition,
    serviceConfig,
    provider,
    ephemeralKeys,
    orgSettings,
    service.catalogSlug,
    service.id
  );

  // Pre-create on-VM agent credentials so Terraform can install the agent
  // before the service provisioner needs rendered secrets.
  await injectAgentCredentialsIntoTfVars(service, definition, tfvars, logger);

  // Inject bastion key path (Proxmox host SSH key, NOT the ephemeral VM key)
  const creds = provider.credentials as Record<string, unknown>;
  if (provider.type === 'PROXMOX' && creds.sshJumpHost) {
    const mountedKey = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
    const bastionKeyPath = path.join(workspacePath, '.bastion-key');
    try {
      await fs.access(mountedKey);
      await fs.copyFile(mountedKey, bastionKeyPath);
      await fs.chmod(bastionKeyPath, 0o600);
      try {
        await execFileAsync('ssh-keygen', [
          '-p',
          '-m',
          'PEM',
          '-f',
          bastionKeyPath,
          '-N',
          '',
          '-P',
          '',
        ]);
      } catch {
        // If conversion fails (already PEM), use as-is
      }
      tfvars['ssh_bastion_key_path'] = bastionKeyPath;
    } catch {
      if (creds.sshPrivateKey) {
        tfvars['ssh_bastion_key_path'] = path.join(workspacePath, '.proxmox-ssh-key');
      }
    }
  }

  // Inject version from versions.json
  try {
    const versionsPath = path.resolve('/app/packages/services/versions.json');
    const altPath = path.join(process.cwd(), 'packages/services/versions.json');
    let versions: Record<string, string> = {};
    try {
      versions = JSON.parse(await fs.readFile(versionsPath, 'utf-8'));
    } catch {
      try {
        versions = JSON.parse(await fs.readFile(altPath, 'utf-8'));
      } catch {
        /* no file */
      }
    }
    const version = versions[service.catalogSlug];
    if (version) {
      if (!tfvars[`${service.catalogSlug}_version`]) {
        tfvars[`${service.catalogSlug}_version`] = version;
      }
    }
  } catch {
    /* no version info */
  }

  // F-P6-005: inject blue-green / canary deployment strategy into tfvars.
  applyDeploymentStrategy(tfvars, service);

  return tfvars;
}
