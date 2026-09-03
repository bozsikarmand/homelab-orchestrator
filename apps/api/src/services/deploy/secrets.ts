/**
 * Backend-agnostic secret management for the deploy engine.
 * Handles dynamic database registration and on-VM agent installation.
 */

import type { Service, Provider } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import type { EphemeralKeyPair } from '../ssh-keygen.js';
import { getSecretsManager, type AgentTemplate } from '../secrets-manager.js';
import { JobLogger } from '../../jobs/log.js';
import { buildSshArgs, resolveProviderKeyPath } from './ssh.js';
import * as path from 'path';

/**
 * If the service uses on-VM agent templates, create the agent credentials
 * before Terraform runs so the Terraform module can install the agent itself.
 * Mutates `tfvars` in place with openbao_address / openbao_role_id /
 * openbao_secret_id (or Infisical equivalents) when applicable.
 *
 * Supports both single-VM services (ip_address tfvar) and multi-VM services
 * (<role>_ip_address tfvars, e.g. db_ip_address / web_ip_address).
 */
export async function injectAgentCredentialsIntoTfVars(
  service: Service,
  definition: ServiceDefinition,
  tfvars: Record<string, unknown>,
  logger: JobLogger
): Promise<void> {
  const secretsMgr = await getSecretsManager();
  if (!secretsMgr?.capabilities.agentTemplates) return;
  if (!definition.openbaoAgentTemplates || definition.openbaoAgentTemplates.length === 0) return;

  const vmRoles = [...new Set(definition.openbaoAgentTemplates.map((t) => t.vmRole))];

  // Resolve VM IPs: single-VM services use ip_address; multi-VM services use
  // <role>_ip_address. Roles without an IP are skipped with a warning.
  const roleIps: Array<{ role: string; ip: string }> = [];
  const singleVmIp = tfvars['ip_address'] ? String(tfvars['ip_address']).split('/')[0] : undefined;

  if (singleVmIp) {
    const primaryRole = vmRoles.includes('app')
      ? 'app'
      : vmRoles.includes('web')
        ? 'web'
        : vmRoles.includes('proxy')
          ? 'proxy'
          : vmRoles[0];
    roleIps.push({ role: primaryRole, ip: singleVmIp });
  } else {
    for (const role of vmRoles) {
      const ipKey = `${role}_ip_address`;
      const rawIp = tfvars[ipKey];
      if (rawIp) {
        roleIps.push({ role, ip: String(rawIp).split('/')[0] });
      }
    }
  }

  if (roleIps.length === 0) {
    await logger.warn('No ip_address or <role>_ip_address tfvars — cannot pre-create on-VM agent credentials');
    return;
  }

  let firstOpenbaoAddr: string | undefined;
  let firstInfisicalAddr: string | undefined;

  for (const { role, ip } of roleIps) {
    try {
      const creds = await secretsMgr.prepareAgentCredentials({
        serviceId: service.id,
        vmRole: role,
        vmIp: ip,
      });
      if (!creds) continue;

      if (creds.roleId && creds.secretId && creds.openbaoAddr) {
        firstOpenbaoAddr ??= creds.openbaoAddr;
        tfvars['openbao_address'] = creds.openbaoAddr;
        tfvars[`openbao_role_id_${role}`] = creds.roleId;
        tfvars[`openbao_secret_id_${role}`] = creds.secretId;
        // Keep legacy single-VM names for the first role so existing modules
        // don't break during the transition.
        if (!tfvars['openbao_role_id']) {
          tfvars['openbao_role_id'] = creds.roleId;
          tfvars['openbao_secret_id'] = creds.secretId;
        }
        await logger.info(`Pre-created OpenBao AppRole for ${role} VM (${ip})`);
      } else if (creds.clientId && creds.clientSecret && creds.infisicalAddr) {
        firstInfisicalAddr ??= creds.infisicalAddr;
        tfvars['infisical_address'] = creds.infisicalAddr;
        tfvars[`infisical_client_id_${role}`] = creds.clientId;
        tfvars[`infisical_client_secret_${role}`] = creds.clientSecret;
        if (!tfvars['infisical_client_id']) {
          tfvars['infisical_client_id'] = creds.clientId;
          tfvars['infisical_client_secret'] = creds.clientSecret;
        }
        await logger.info(`Pre-created Infisical machine identity for ${role} VM (${ip})`);
      }
    } catch (err: any) {
      await logger.warn(`Failed to pre-create on-VM agent credentials for ${role} VM: ${err.message}`);
    }
  }

  // Ensure a single address variable is set even when only per-role credentials
  // were injected; some modules read openbao_address directly.
  if (firstOpenbaoAddr && !tfvars['openbao_address']) {
    tfvars['openbao_address'] = firstOpenbaoAddr;
  }
  if (firstInfisicalAddr && !tfvars['infisical_address']) {
    tfvars['infisical_address'] = firstInfisicalAddr;
  }
}

/**
 * Register the deployed database with the configured secrets backend's
 * dynamic credential engine.
 * Only applies to services that have an oracle_sys_password variable.
 */
export async function registerDynamicDatabase(
  service: Service,
  definition: ServiceDefinition,
  tfvars: Record<string, unknown>,
  outputs: Record<string, unknown>,
  logger: JobLogger
): Promise<void> {
  const hasOracleDb = (definition.variables ?? []).some((v) => v.name === 'oracle_sys_password');
  if (!hasOracleDb) return;

  const secretsMgr = await getSecretsManager();
  if (!secretsMgr?.capabilities.databaseEngine) {
    await logger.info(
      `Secrets backend ${secretsMgr?.backend ?? 'none'} does not support dynamic database credentials — skipping DB registration`
    );
    return;
  }

  try {
    const dbIpOutput = outputs['db_vm_ip'] ?? outputs['vm_ip'];
    const dbIp = dbIpOutput
      ? typeof dbIpOutput === 'object'
        ? ((dbIpOutput as Record<string, unknown>).value as string)
        : String(dbIpOutput)
      : null;

    if (!dbIp) {
      await logger.warn('No DB IP in terraform outputs — skipping Database Engine registration');
      return;
    }

    const host = dbIp.includes('/') ? dbIp.split('/')[0] : dbIp;

    // SYS password is no longer passed through Terraform state; read it from
    // the configured secrets backend (stored flat as oracle_sys_password).
    let sysPassword = '';
    try {
      const serviceSecrets = await secretsMgr.readServiceSecrets(service.catalogSlug, service.id);
      sysPassword = String(serviceSecrets?.oracle_sys_password ?? '');
    } catch (err: any) {
      await logger.warn(`Failed to read SYS password from secrets backend: ${err.message}`);
    }
    if (!sysPassword) {
      await logger.warn('No SYS password available in secrets backend — skipping Database Engine registration');
      return;
    }

    const oracleVersion = String(tfvars['oracle_version'] || '26ai');
    const serviceName = oracleVersion === '19c' ? 'XEPDB1' : 'FREEPDB1';

    await logger.info(
      `Registering Oracle DB (${host}:1521/${serviceName}) with ${secretsMgr.backend} dynamic secrets...`
    );

    await secretsMgr.registerDatabase({
      serviceId: service.id,
      dbType: 'oracle',
      host,
      port: 1521,
      serviceName,
      adminUsername: 'SYS',
      adminPassword: sysPassword,
    });

    await logger.info(
      `Oracle DB registered with ${secretsMgr.backend} — dynamic credentials available`
    );

    // OpenBao-specific: rotate root credentials after registration
    if (secretsMgr.backend === 'openbao') {
      try {
        const { getOpenBaoDatabaseService } = await import('../openbao-database.js');
        const dbService = await getOpenBaoDatabaseService();
        await dbService?.rotateRootCredentials(`svc-${service.id}-oracle`);
        await logger.info('SYS root password rotated — original password invalidated');
      } catch (err: any) {
        await logger.warn(`Root rotation failed (non-critical): ${err.message}`);
      }
    }
  } catch (err: any) {
    await logger.warn(`Database Engine registration failed (non-critical): ${err.message}`);
  }
}

/**
 * @deprecated Use `registerDynamicDatabase` instead.
 */
export const registerWithDatabaseEngine = registerDynamicDatabase;

/**
 * Install the configured secrets backend's on-VM agent on deployed VMs.
 * Creates per-VM credentials and runs install/configure scripts via SSH.
 */
export async function installSecretsAgent(
  service: Service,
  outputs: Record<string, unknown>,
  ephemeralKeys: Map<string, EphemeralKeyPair>,
  provider: Provider,
  logger: JobLogger,
  serviceDefinition?: ServiceDefinition
): Promise<void> {
  const secretsMgr = await getSecretsManager();
  if (!secretsMgr?.capabilities.agentTemplates) {
    await logger.info(
      `Secrets backend ${secretsMgr?.backend ?? 'none'} does not support on-VM agent templates — skipping agent install`
    );
    return;
  }

  const creds = provider.credentials as Record<string, unknown>;

  // Determine which VMs to install the agent on
  const vmEntries: Array<{ role: string; ip: string; keyPath: string }> = [];

  for (const [prefix, key] of ephemeralKeys) {
    if (!prefix) continue;
    const ipKey = `${prefix}_vm_ip`;
    const ipOutput = outputs[ipKey];
    if (ipOutput) {
      const ip =
        typeof ipOutput === 'object'
          ? ((ipOutput as Record<string, unknown>).value as string)
          : String(ipOutput);
      const stripped = ip.includes('/') ? ip.split('/')[0] : ip;
      vmEntries.push({ role: prefix, ip: stripped, keyPath: key.privateKeyPath });
    }
  }

  // Single-VM fallback
  if (vmEntries.length === 0 && ephemeralKeys.has('')) {
    const ipOutput = outputs['vm_ip'] ?? outputs['ip_address'];
    if (ipOutput) {
      const ip =
        typeof ipOutput === 'object'
          ? ((ipOutput as Record<string, unknown>).value as string)
          : String(ipOutput);
      const stripped = ip.includes('/') ? ip.split('/')[0] : ip;
      vmEntries.push({ role: 'app', ip: stripped, keyPath: ephemeralKeys.get('')!.privateKeyPath });
    }
  }

  let openbaoAddr: string | undefined;
  if (secretsMgr.backend === 'openbao') {
    const { serviceRepository } = await import('../../repositories/service.js');
    const openbaoService = await serviceRepository.findFirst({
      where: { catalogSlug: 'openbao', status: 'RUNNING' },
      select: { outputs: true, ipAddress: true },
    });
    if (!openbaoService) {
      await logger.info('No running OpenBao service found — skipping Agent install');
      return;
    }

    const baoOutputs = openbaoService.outputs as Record<string, unknown> | null;
    const apiAddrOutput = baoOutputs?.api_addr;
    openbaoAddr =
      (typeof apiAddrOutput === 'string'
        ? apiAddrOutput
        : typeof apiAddrOutput === 'object' && apiAddrOutput !== null
          ? ((apiAddrOutput as Record<string, unknown>).value as string | undefined)
          : undefined) ??
      (openbaoService.ipAddress ? `https://${openbaoService.ipAddress}:8200` : undefined);
    if (!openbaoAddr) return;
  }

  for (const vm of vmEntries) {
    try {
      await logger.info(`Installing ${secretsMgr.backend} agent on ${vm.role} VM (${vm.ip})...`);

      const dbJumpHost = creds.sshJumpHost ? String(creds.sshJumpHost) : undefined;
      const dbProviderKey = await resolveProviderKeyPath(path.dirname(vm.keyPath));
      const sshBase = buildSshArgs(vm.keyPath, dbJumpHost, dbProviderKey);

      const templates: AgentTemplate[] = (serviceDefinition?.openbaoAgentTemplates ?? [])
        .filter((t) => t.vmRole === vm.role)
        .map((t) => ({
          name: t.name,
          field: t.field,
          destination: t.destination,
          perms: t.perms,
        }));

      await secretsMgr.installAgent({
        serviceId: service.id,
        serviceSlug: service.catalogSlug,
        vmRole: vm.role,
        vmIp: vm.ip,
        sshArgs: sshBase,
        templates,
        openbaoAddr,
        logger,
      });

      await logger.info(`${secretsMgr.backend} agent installed on ${vm.role} VM (${vm.ip})`);
    } catch (err: any) {
      await logger.warn(
        `${secretsMgr.backend} agent install failed on ${vm.role} VM (non-critical): ${err.message}`
      );
    }
  }
}

/**
 * @deprecated Use `installSecretsAgent` instead.
 */
export const installOpenBaoAgent = installSecretsAgent;
