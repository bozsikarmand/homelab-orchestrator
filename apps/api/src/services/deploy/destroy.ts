/**
 * Service destruction helpers for the deploy engine.
 *
 * Tries `terraform destroy` first (using the saved workspace), falls back
 * to the Proxmox API when state is unavailable, and then runs the cleanup
 * chain: workspace removal, VM agent / dynamic database / KV secret cleanup
 * in the secrets backend, Keycloak auth revert, and Cloudflare DNS removal.
 */

import * as fs from 'fs/promises';
import type { Service, Provider } from '../../generated/prisma/client.js';
import { TerraformRunner } from '../terraform/runner.js';
import { JobLogger } from '../../jobs/log.js';
import {
  generateEphemeralKeyPair,
  generateEphemeralKeyPairs,
  cleanupEphemeralKeyPair,
  type EphemeralKeyPair,
} from '../ssh-keygen.js';
import { getConfigService } from '../config.js';
import { getSecretsManager } from '../secrets-manager.js';
import { buildTfEnv, writeProviderConfig, cleanupProviderCredentials } from './terraform.js';
import { getVmPrefixes } from './utils.js';
import { cleanupServiceDns } from './cloudflare.js';

/**
 * Run `terraform destroy` against the saved workspace.
 * Returns true when the destroy succeeded (or there was nothing to destroy).
 */
export async function destroyTerraformWorkspace(
  service: Service,
  provider: Provider,
  logger: JobLogger,
  signal?: AbortSignal
): Promise<boolean> {
  let workspaceExists = false;
  if (service.tfStatePath) {
    try {
      await fs.access(service.tfStatePath);
      workspaceExists = true;
    } catch {
      await logger.warn(
        `Workspace not found at ${service.tfStatePath} — skipping terraform destroy`
      );
    }
  }

  if (!service.tfStatePath || !workspaceExists) {
    await logger.warn('No terraform state path found — skipping terraform destroy');
    return false;
  }

  const tfEnv = buildTfEnv(provider);
  const runner = new TerraformRunner(tfEnv);

  runner.on('log', (entry) => {
    logger.log(entry.level, entry.message).catch(() => {});
  });

  if (signal) {
    signal.addEventListener('abort', () => runner.cancel(), { once: true });
  }

  await writeProviderConfig(service.tfStatePath, provider);

  // Generate ephemeral key(s) for destroy
  const { getServiceDefinition } = await import('../catalog.js');
  const destroyDef = await getServiceDefinition(service.catalogSlug);
  const destroyConfig = (service.config as Record<string, unknown>) || {};
  const destroyPrefixes = destroyDef ? getVmPrefixes(destroyDef, destroyConfig) : [];

  let destroyKeys: Map<string, EphemeralKeyPair>;
  if (destroyPrefixes.length > 0) {
    destroyKeys = await generateEphemeralKeyPairs(service.tfStatePath, destroyPrefixes);
  } else {
    const key = await generateEphemeralKeyPair(service.tfStatePath);
    destroyKeys = new Map([['', key]]);
  }

  try {
    await logger.info('Running terraform destroy...');
    await logger.progress(20);
    const result = await runner.destroy(service.tfStatePath);
    if (result.success) {
      return true;
    }
    await logger.warn(`Terraform destroy failed: ${result.error}`);
    return false;
  } finally {
    for (const key of destroyKeys.values()) {
      await cleanupEphemeralKeyPair(key.privateKeyPath);
    }
    // F-P2-001: remove provider credential files after destroy.
    await cleanupProviderCredentials(service.tfStatePath).catch(() => {});
  }
}

/**
 * Fallback: destroy VM(s) directly via the Proxmox API.
 * Skips terraform-less services (imported VMs) — only the record should be deleted.
 */
export async function destroyVmsViaProviderApi(
  service: Service,
  provider: Provider,
  logger: JobLogger,
  tfDestroyed: boolean
): Promise<void> {
  const { getServiceDefinition } = await import('../catalog.js');
  const fallbackDef = await getServiceDefinition(service.catalogSlug);
  if (tfDestroyed || provider.type !== 'PROXMOX' || !fallbackDef?.terraform) return;

  const vmIds = new Set<number>();
  if (service.vmId) vmIds.add(service.vmId);

  const outputs = service.outputs as Record<string, unknown> | null;
  if (outputs) {
    for (const [key, val] of Object.entries(outputs)) {
      if (key.includes('vm_id') && val != null) {
        const raw = typeof val === 'object' ? (val as Record<string, unknown>).value : val;
        const num = Number(raw);
        if (!isNaN(num) && num > 0) vmIds.add(num);
      }
    }
  }

  if (vmIds.size === 0) return;

  await logger.info(
    `Falling back to Proxmox API to destroy ${vmIds.size} VM(s): ${[...vmIds].join(', ')}...`
  );
  await logger.progress(60);
  for (const vmId of vmIds) {
    await destroyViaProxmox(provider, vmId, logger);
  }
}

/**
 * Post-destroy cleanup chain: workspace, secrets backend registrations,
 * Keycloak auth revert, Cloudflare DNS.
 */
export async function cleanupAfterDestroy(service: Service, logger: JobLogger): Promise<void> {
  // Clean up terraform workspace
  if (service.tfStatePath) {
    try {
      await fs.rm(service.tfStatePath, { recursive: true, force: true });
    } catch {
      /* Ignore */
    }
  }

  // Clean up secrets backend VM agents (AppRoles, identities, etc.)
  try {
    const secretsMgr = await getSecretsManager();
    if (secretsMgr?.capabilities.agentTemplates) {
      await secretsMgr.cleanupAgent(service.id);
      await logger.info(`VM agents cleaned up from ${secretsMgr.backend}`);
    }
  } catch (err: any) {
    await logger.warn(`Failed to clean up VM agents: ${err.message}`);
  }

  // Clean up dynamic database registrations
  try {
    const secretsMgr = await getSecretsManager();
    if (secretsMgr?.capabilities.databaseEngine) {
      await secretsMgr.unregisterDatabase(service.id);
      await logger.info(`Database Engine registrations removed from ${secretsMgr.backend}`);
    }
  } catch (err: any) {
    await logger.warn(`Failed to clean up Database Engine: ${err.message}`);
  }

  // Clean up KV secrets stored in the configured secrets manager
  if (service.secretsBackend && service.secretsBackend !== 'local') {
    try {
      const secretsMgr = await getSecretsManager();
      if (secretsMgr) {
        await secretsMgr.deleteServiceSecrets(service.catalogSlug, service.id);
        await logger.info(`KV secrets removed from ${secretsMgr.backend}`);
      }
    } catch (err: any) {
      await logger.warn(`Failed to clean up secrets: ${err.message}`);
    }
  }

  // If destroying Keycloak, revert auth to bootstrap mode
  if (service.catalogSlug === 'keycloak') {
    try {
      const configService = getConfigService();
      const authConfig = await configService.getConfig('auth.keycloak');
      if (authConfig) {
        await configService.deleteConfig('auth.keycloak');
        const { invalidateAuthModeCache } = await import('../../middleware/auth.js');
        await invalidateAuthModeCache();
        await logger.info('Keycloak auth disabled — reverted to bootstrap mode');
      }
    } catch (err: any) {
      await logger.warn(`Failed to disable Keycloak auth: ${err.message}`);
    }
  }

  // Clean up Cloudflare DNS + tunnel ingress (skip if the service opted out)
  const { getServiceDefinition } = await import('../catalog.js');
  const cleanupDef = await getServiceDefinition(service.catalogSlug);
  if (!cleanupDef?.skipCloudflareDns) {
    try {
      await cleanupServiceDns(service, logger);
    } catch (err: any) {
      await logger.warn(`CF cleanup failed (non-critical): ${err.message}`);
    }
  }
}

/**
 * Destroy a VM directly via Proxmox API (fallback when terraform state is unavailable).
 */
async function destroyViaProxmox(
  provider: Provider,
  vmId: number,
  logger: JobLogger
): Promise<void> {
  const creds = provider.credentials as Record<string, unknown>;
  const endpoint = String(creds.endpoint || '').replace(/\/$/, '');
  const node = String(creds.defaultNode || 'pve');

  let token: string;
  if (creds.tokenId && creds.tokenSecret) {
    token = `PVEAPIToken=${creds.tokenId}=${creds.tokenSecret}`;
  } else if (creds.apiToken) {
    token = `PVEAPIToken=${creds.apiToken}`;
  } else {
    await logger.warn(`Cannot destroy VM ${vmId}: no API token`);
    return;
  }

  // F-P2-005: insecure TLS is only allowed in non-production environments.
  const isProduction = process.env.NODE_ENV === 'production';
  const insecure = !isProduction && (creds as Record<string, unknown>).insecureTls === true;

  // Use undici fetch for insecure TLS (per-request, does NOT affect global fetch)
  const doFetch = async (url: string, opts: any) => {
    if (insecure) {
      const undici = await import('undici');
      return undici.fetch(url, {
        ...opts,
        dispatcher: new undici.Agent({ connect: { rejectUnauthorized: false } }),
      }) as unknown as Response;
    }
    return fetch(url, opts);
  };

  try {
    // Stop VM
    await doFetch(`${endpoint}/api2/json/nodes/${node}/qemu/${vmId}/status/stop`, {
      method: 'POST',
      headers: { Authorization: token },
    });
    await logger.info(`Stopping VM ${vmId}...`);

    // Wait for stop
    await new Promise((resolve) => setTimeout(resolve, 5000));

    // Destroy VM
    const res = await doFetch(
      `${endpoint}/api2/json/nodes/${node}/qemu/${vmId}?purge=1&destroy-unreferenced-disks=1`,
      { method: 'DELETE', headers: { Authorization: token } }
    );

    if (res.ok) {
      await logger.info(`VM ${vmId} destroyed via Proxmox API`);
    } else {
      const body = await res.text();
      await logger.warn(`Failed to destroy VM ${vmId}: ${body}`);
    }
  } catch (err: any) {
    await logger.warn(`VM ${vmId} destroy error: ${err.message}`);
  }
}
