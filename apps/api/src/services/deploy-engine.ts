import type { Service, Provider } from '@prisma/client';
import * as fs from 'fs/promises';
import * as path from 'path';
import { prisma } from '../lib/prisma.js';
import { TerraformRunner } from './terraform/runner.js';
import { JobLogger } from '../jobs/log.js';
import type { ServiceDefinition } from './catalog.js';

/**
 * Orchestrates service deployments via Terraform.
 *
 * Flow:
 *  1. Prepare workspace (copy .tf files)
 *  2. Generate tfvars from service config + provider credentials
 *  3. terraform init → apply
 *  4. Read outputs → update service record
 */
export class DeployEngine {
  /**
   * Deploy a service.
   */
  async deploy(
    service: Service,
    definition: ServiceDefinition,
    provider: Provider,
    logger: JobLogger,
  ): Promise<void> {
    const creds = provider.credentials as Record<string, unknown>;
    const tfEnv = this.buildTfEnv(provider);
    const runner = new TerraformRunner(tfEnv);

    // Stream terraform logs to job logger
    runner.on('log', (entry) => {
      logger.log(entry.level, entry.message).catch(() => {});
    });

    // 1. Prepare workspace
    await logger.info(`Preparing workspace for ${definition.name}...`);
    await logger.progress(5);
    const workspacePath = await runner.prepareWorkspace(
      service.orgId,
      service.id,
      service.catalogSlug,
    );

    // 2. Write SSH private key to temp file (provisioners need a file path)
    let sshKeyPath: string | null = null;
    if (creds.sshPrivateKey) {
      sshKeyPath = path.join(workspacePath, '.deploy-key');
      await fs.writeFile(sshKeyPath, String(creds.sshPrivateKey).trim() + '\n', { mode: 0o600 });
    }

    // 3. Write tfvars
    await logger.info('Generating terraform variables...');
    await logger.progress(10);
    const tfvars = this.buildTfVars(
      definition,
      service.config as Record<string, unknown>,
      provider,
      sshKeyPath,
    );
    await runner.writeTfvars(workspacePath, tfvars);

    try {
      // 4. Init
      await logger.info('Running terraform init...');
      await logger.progress(15);
      const initResult = await runner.init(workspacePath);
      if (!initResult.success) {
        throw new Error(`Terraform init failed: ${initResult.error}`);
      }

      // 5. Apply
      await logger.info('Running terraform apply...');
      await logger.progress(30);
      const applyResult = await runner.apply(workspacePath);
      if (!applyResult.success) {
        throw new Error(`Terraform apply failed: ${applyResult.error}`);
      }

      // 6. Read outputs
      await logger.info('Reading terraform outputs...');
      await logger.progress(90);
      const outputs = await runner.getOutput(workspacePath);

      // 7. Extract IP and VM ID from outputs
      let ipAddress: string | null = null;
      let vmId: number | null = null;

      const ipOutput = outputs['vm_ip'] ?? outputs['ip_address'] ?? outputs['public_ip'];
      if (ipOutput) {
        ipAddress = typeof ipOutput === 'object' && ipOutput !== null
          ? (ipOutput as any).value
          : String(ipOutput);
      }

      const vmIdOutput = outputs['vm_id'] ?? outputs['vmid'];
      if (vmIdOutput) {
        const raw = typeof vmIdOutput === 'object' && vmIdOutput !== null
          ? (vmIdOutput as any).value
          : vmIdOutput;
        vmId = typeof raw === 'number' ? raw : parseInt(String(raw), 10) || null;
      }

      // 8. Update service
      await prisma.service.update({
        where: { id: service.id },
        data: {
          status: 'RUNNING',
          ipAddress,
          vmId,
          outputs: outputs as any,
          tfStatePath: workspacePath,
        },
      });

      await logger.info('Deployment complete');
      await logger.progress(100);
    } finally {
      // Clean up SSH key temp file
      if (sshKeyPath) {
        await fs.unlink(sshKeyPath).catch(() => {});
      }
    }
  }

  /**
   * Destroy a deployed service.
   */
  async destroy(service: Service, provider: Provider, logger: JobLogger): Promise<void> {
    const creds = provider.credentials as Record<string, unknown>;
    const tfEnv = this.buildTfEnv(provider);
    const runner = new TerraformRunner(tfEnv);

    runner.on('log', (entry) => {
      logger.log(entry.level, entry.message).catch(() => {});
    });

    if (!service.tfStatePath) {
      await logger.warn('No terraform state path found — skipping terraform destroy');
    } else {
      // Write SSH key for destroy too (provisioners may need it for dependency graph)
      let sshKeyPath: string | null = null;
      if (creds.sshPrivateKey) {
        sshKeyPath = path.join(service.tfStatePath, '.deploy-key');
        await fs.writeFile(sshKeyPath, String(creds.sshPrivateKey).trim() + '\n', { mode: 0o600 });
      }

      try {
        await logger.info('Running terraform destroy...');
        await logger.progress(20);
        const result = await runner.destroy(service.tfStatePath);
        if (!result.success) {
          throw new Error(`Terraform destroy failed: ${result.error}`);
        }
      } finally {
        if (sshKeyPath) {
          await fs.unlink(sshKeyPath).catch(() => {});
        }
      }
    }

    // Clean up service record
    await prisma.service.delete({ where: { id: service.id } });

    await logger.info('Service destroyed');
    await logger.progress(100);
  }

  /**
   * Build provider-specific environment variables for Terraform.
   */
  private buildTfEnv(provider: Provider): Record<string, string> {
    const creds = provider.credentials as Record<string, unknown>;
    const env: Record<string, string> = {};

    switch (provider.type) {
      case 'PROXMOX': {
        if (creds.endpoint) env.PM_API_URL = `${creds.endpoint}/api2/json`;

        // Handle both tokenId+tokenSecret (from setup wizard) and combined apiToken
        if (creds.tokenId && creds.tokenSecret) {
          env.PM_API_TOKEN_ID = String(creds.tokenId);
          env.PM_API_TOKEN_SECRET = String(creds.tokenSecret);
        } else if (creds.apiToken) {
          const token = String(creds.apiToken);
          const eqIdx = token.indexOf('=');
          if (eqIdx !== -1) {
            env.PM_API_TOKEN_ID = token.substring(0, eqIdx);
            env.PM_API_TOKEN_SECRET = token.substring(eqIdx + 1);
          }
        }

        // Skip TLS verification for self-signed certs (common in homelab)
        env.PM_TLS_INSECURE = '1';
        break;
      }

      case 'HETZNER':
        if (creds.apiToken) env.HCLOUD_TOKEN = String(creds.apiToken);
        break;

      case 'AWS':
        if (creds.accessKeyId) env.AWS_ACCESS_KEY_ID = String(creds.accessKeyId);
        if (creds.secretAccessKey) env.AWS_SECRET_ACCESS_KEY = String(creds.secretAccessKey);
        if (creds.region) env.AWS_DEFAULT_REGION = String(creds.region);
        break;
    }

    return env;
  }

  /**
   * Build terraform variables from service config + definition mapping.
   */
  private buildTfVars(
    definition: ServiceDefinition,
    config: Record<string, unknown>,
    provider: Provider,
    sshKeyPath: string | null,
  ): Record<string, unknown> {
    const vars: Record<string, unknown> = {};
    const creds = provider.credentials as Record<string, unknown>;

    // Map user config to terraform variables using the definition's variable mapping.
    // YAML format: { configKey: terraformVarName }
    if (definition.terraform?.variableMapping) {
      for (const [configKey, tfVar] of Object.entries(definition.terraform.variableMapping)) {
        if (config[configKey] !== undefined) {
          vars[tfVar as string] = config[configKey];
        }
      }
    }

    // Also pass any config values that match terraform variable names directly
    for (const variable of definition.variables ?? []) {
      const tfName = variable.name;
      if (config[tfName] !== undefined && !(tfName in vars)) {
        vars[tfName] = config[tfName];
      }
    }

    // Inject infrastructure variables from config (VM ID, IP, gateway)
    if (config.vm_id !== undefined) vars['vm_id'] = Number(config.vm_id);
    if (config.ip_address) vars['ip_address'] = config.ip_address;
    if (config.gateway) vars['gateway'] = config.gateway;

    // Inject provider-specific infrastructure variables
    switch (provider.type) {
      case 'PROXMOX': {
        if (creds.defaultNode) vars['proxmox_node'] = creds.defaultNode;
        if (creds.sshPublicKey) vars['ssh_public_keys'] = [String(creds.sshPublicKey)];
        if (sshKeyPath) vars['ssh_private_key_path'] = sshKeyPath;

        // SSH jump host for accessing VMs on private networks
        if (creds.sshJumpHost) {
          vars['ssh_jump_host'] = String(creds.sshJumpHost);
        }
        break;
      }
    }

    return vars;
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
