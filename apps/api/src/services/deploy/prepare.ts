/**
 * Workspace preparation phase for the deploy engine.
 *
 * Copies the service's .tf files into a per-service workspace, points the
 * Terraform state backend at a per-service PostgreSQL schema (state
 * locking/versioning, F-P1-001), writes the provider configuration, and
 * generates the ephemeral SSH key pair(s) Terraform uses to reach the VMs
 * (one key per VM for multi-VM services).
 */

import type { Service, Provider } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import { serviceRepository } from '../../repositories/service.js';
import { TerraformRunner } from '../terraform/runner.js';
import { JobLogger } from '../../jobs/log.js';
import {
  generateEphemeralKeyPair,
  generateEphemeralKeyPairs,
  type EphemeralKeyPair,
} from '../ssh-keygen.js';
import { writeProviderConfig } from './terraform.js';
import { getVmPrefixes } from './utils.js';

const TF_BACKEND_SCHEMA_PREFIX = process.env.TF_BACKEND_SCHEMA_PREFIX || 'tf_state';

export interface PreparedWorkspace {
  workspacePath: string;
  ephemeralKeys: Map<string, EphemeralKeyPair>;
}

export async function prepareDeployWorkspace(
  service: Service,
  definition: ServiceDefinition,
  provider: Provider,
  runner: TerraformRunner,
  logger: JobLogger
): Promise<PreparedWorkspace> {
  await logger.info(`Preparing workspace for ${definition.name}...`);
  await logger.progress(5);
  const workspacePath = await runner.prepareWorkspace(
    service.orgId,
    service.id,
    service.catalogSlug
  );

  // Save workspace path early so destroy can find terraform state if deploy fails midway
  await serviceRepository.update({
    where: { id: service.id },
    data: { tfStatePath: workspacePath },
  });

  // Configure remote PostgreSQL backend for state locking/versioning (F-P1-001)
  // Read late (not at module load) so tests and alternative runtimes can
  // override the prefix per-run.
  const stateSchema = `${process.env.TF_BACKEND_PG_SCHEMA_PREFIX || 'tf_state'}_${service.id}`;
  await runner.writeBackendConfig(workspacePath, stateSchema);

  // Write provider configuration (SSH access to Proxmox host)
  await writeProviderConfig(workspacePath, provider);

  // Generate ephemeral SSH key pair(s) — one per VM for multi-VM services
  const config = (service.config as Record<string, unknown>) || {};
  const vmPrefixes = getVmPrefixes(definition, config);

  let ephemeralKeys: Map<string, EphemeralKeyPair>;
  if (vmPrefixes.length > 0) {
    await logger.info(
      `Generating ${vmPrefixes.length} ephemeral SSH key pairs (${vmPrefixes.join(', ')})...`
    );
    ephemeralKeys = await generateEphemeralKeyPairs(workspacePath, vmPrefixes);
  } else {
    await logger.info('Generating ephemeral SSH key pair...');
    const key = await generateEphemeralKeyPair(workspacePath);
    ephemeralKeys = new Map([['', key]]);
  }

  return { workspacePath, ephemeralKeys };
}
