/**
 * Orchestrates service deployments via Terraform.
 *
 * Coordinates the deploy phases (each lives in `./deploy/`):
 *  1. prepare      — workspace, state backend, provider config, ephemeral keys
 *  2. config       — effective service config + dependency auto-resolution
 *  3. tfvars       — terraform variables, agent credentials, pinned versions
 *  4. init → apply — via TerraformRunner
 *  5. outputs      — persist IP/VM ID, register container host
 *  6. credentials  — collect via SSH, store in the secrets backend
 *  7. post-deploy  — platform auto-config (OpenBao/Keycloak/Traefik), CF DNS,
 *                    game-server plugins
 *
 * Destruction mirrors the same structure (see `./deploy/destroy.ts`).
 */

import { containerHostRepository } from '../repositories/containerHost.js';
import { serviceRepository } from '../repositories/service.js';
import type { Service, Provider } from '../generated/prisma/client.js';
import type { ServiceDefinition } from './catalog.js';
import { TerraformRunner } from './terraform/runner.js';
import { JobLogger } from '../jobs/log.js';
import { cleanupEphemeralKeyPair } from './ssh-keygen.js';
import { buildTfEnv, cleanupProviderCredentials } from './deploy/terraform.js';
import { deployContainer, destroyContainer } from './deploy/container.js';
import { prepareDeployWorkspace } from './deploy/prepare.js';
import { resolveServiceConfig } from './deploy/service-config.js';
import { buildDeployTfVars } from './deploy/tfvars.js';
import { recordDeployOutputs } from './deploy/outputs.js';
import { collectAndStoreCredentials } from './deploy/credentials.js';
import { runPostDeployHooks } from './deploy/post-deploy.js';
import { deployImportedVm } from './deploy/import-vm.js';
import {
  destroyTerraformWorkspace,
  destroyVmsViaProviderApi,
  cleanupAfterDestroy,
} from './deploy/destroy.js';

export { applyDeploymentStrategy } from './deploy/tfvars.js';

export class DeployEngine {
  /**
   * Deploy a service.
   */
  async deploy(
    service: Service,
    definition: ServiceDefinition,
    provider: Provider,
    logger: JobLogger,
    signal?: AbortSignal
  ): Promise<void> {
    const tfEnv = buildTfEnv(provider);
    const runner = new TerraformRunner(tfEnv);

    // Stream terraform logs to job logger
    runner.on('log', (entry) => {
      logger.log(entry.level, entry.message).catch(() => {});
    });

    // Wire cancellation to the terraform runner
    if (signal) {
      signal.addEventListener('abort', () => runner.cancel(), { once: true });
    }

    // Terraform-less path: import/adopt an existing VM without recreating it.
    if (!definition.terraform) {
      await deployImportedVm(service, definition, provider, logger);
      return;
    }

    // Container mode: deploy as a container on a shared Container Host.
    if (service.provisioningMode === 'container') {
      if (!service.containerHostId) {
        throw new Error('Container host is required for container-mode deployment');
      }
      const containerHost = await containerHostRepository.findUnique({
        where: { id: service.containerHostId },
      });
      if (!containerHost) {
        throw new Error('Selected container host not found');
      }
      if (containerHost.status !== 'READY') {
        throw new Error(
          `Container host ${containerHost.name} is not ready (${containerHost.status})`
        );
      }
      await logger.info(`Deploying ${definition.name} as a container on ${containerHost.name}...`);
      await deployContainer(service, definition, containerHost, provider, logger, signal);
      return;
    }

    // 1-3. Prepare workspace, state backend, provider config, ephemeral keys
    const { workspacePath, ephemeralKeys } = await prepareDeployWorkspace(
      service,
      definition,
      provider,
      runner,
      logger
    );

    try {
      // 4. Resolve effective service config (global/org fallbacks, dependencies)
      const { serviceConfig, orgSettings } = await resolveServiceConfig(
        service,
        definition,
        logger
      );

      // 5. Build terraform variables (agent credentials, bastion key, versions)
      const tfvars = await buildDeployTfVars(
        service,
        definition,
        provider,
        serviceConfig,
        orgSettings,
        ephemeralKeys,
        workspacePath,
        logger
      );

      // Write terraform.tfvars.json (JSON format prevents HCL/YAML injection
      // via user-controlled string values; F-P2c-001)
      await runner.writeTfvars(workspacePath, tfvars);

      // 6. Terraform init
      await logger.info('Running terraform init...');
      await logger.progress(15);
      const initResult = await runner.init(workspacePath);
      if (!initResult.success) {
        throw new Error(`Terraform init failed: ${initResult.error}`);
      }

      // 7. Terraform apply
      await logger.info('Running terraform apply...');
      await logger.progress(30);
      const applyResult = await runner.apply(workspacePath);
      if (!applyResult.success) {
        throw new Error(`Terraform apply failed: ${applyResult.error}`);
      }
      await logger.progress(70);

      // F-P2-001: remove provider credential files as soon as terraform is done.
      await cleanupProviderCredentials(workspacePath).catch(() => {});

      // 8. Read outputs and persist IP / VM ID on the service record
      const outputs = await runner.getOutput(workspacePath);
      const { ipAddress } = await recordDeployOutputs(
        service,
        definition,
        outputs,
        tfvars,
        serviceConfig,
        logger
      );

      // 9-10. Collect credentials via SSH, store in the secrets backend
      const credentials = await collectAndStoreCredentials(
        service,
        definition,
        provider,
        tfvars,
        serviceConfig,
        ipAddress,
        ephemeralKeys,
        logger
      );

      // 11-17. Post-deploy hooks (platform auto-config, CF DNS, game plugins)
      await runPostDeployHooks(
        service,
        definition,
        provider,
        tfvars,
        outputs,
        ephemeralKeys,
        workspacePath,
        ipAddress,
        serviceConfig,
        credentials,
        logger
      );

      await logger.info('Deployment complete');
      await logger.progress(100);
    } finally {
      // Clean up ephemeral SSH key pair(s)
      for (const key of ephemeralKeys.values()) {
        await cleanupEphemeralKeyPair(key.privateKeyPath);
      }
      await logger.info('Ephemeral SSH key pair(s) destroyed');
    }
  }

  /**
   * Destroy a service and clean up all resources.
   * Tries terraform destroy first, falls back to Proxmox API if that fails.
   */
  async destroy(
    service: Service,
    provider: Provider,
    logger: JobLogger,
    signal?: AbortSignal
  ): Promise<void> {
    // Container mode: stop + remove container and free port, then continue with DNS/DB cleanup.
    if (service.provisioningMode === 'container') {
      if (service.containerHostId) {
        const containerHost = await containerHostRepository.findUnique({
          where: { id: service.containerHostId },
        });
        if (containerHost) {
          await destroyContainer(service, containerHost, provider, logger);
        }
      }
    }

    const tfDestroyed = await destroyTerraformWorkspace(service, provider, logger, signal);

    await destroyVmsViaProviderApi(service, provider, logger, tfDestroyed);

    await cleanupAfterDestroy(service, logger);

    // Clean up service record
    await serviceRepository.delete({ where: { id: service.id } });

    await logger.info('Service destroyed');
    await logger.progress(100);
  }
}

// Singleton
let deployEngine: DeployEngine | null = null;

export function getDeployEngine(): DeployEngine {
  if (!deployEngine) {
    deployEngine = new DeployEngine();
  }
  return deployEngine;
}
