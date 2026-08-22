/**
 * Orchestrates service deployments via Terraform.
 *
 * Flow:
 *  1. Prepare workspace (copy .tf files)
 *  2. Generate tfvars from service config + provider credentials
 *  3. terraform init → apply
 *  4. Read outputs → update service record
 */

import { containerHostRepository } from '../repositories/containerHost.js';
import { serviceRepository } from '../repositories/service.js';
import type { Service, Provider } from '../generated/prisma/client.js';
import * as fs from 'fs/promises';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { TerraformRunner } from './terraform/runner.js';
import { JobLogger } from '../jobs/log.js';
import {
  generateEphemeralKeyPair,
  generateEphemeralKeyPairs,
  cleanupEphemeralKeyPair,
  type EphemeralKeyPair,
} from './ssh-keygen.js';
import { encryptAsync, getConfigService } from './config.js';
import type { ServiceDefinition } from './catalog.js';
import { createProvider } from '../providers/registry.js';
import { getSecretsManager } from './secrets-manager.js';

// Extracted modules
import {
  buildSshArgs,
  resolveProviderKeyPath,
  runPostDeploy,
  PROVIDER_KEY_PATH,
} from './deploy/ssh.js';
import {
  buildTfEnv,
  buildTfVars,
  writeProviderConfig,
  cleanupProviderCredentials,
} from './deploy/terraform.js';
import { configureServiceDns, installCloudflared, cleanupServiceDns } from './deploy/cloudflare.js';
import {
  registerDynamicDatabase,
  installSecretsAgent,
  injectAgentCredentialsIntoTfVars,
} from './deploy/secrets.js';
import { getVmPrefixes } from './deploy/utils.js';
import { configureKeycloakOidcForGitlab, fetchGitlabRunnerToken } from './deploy/gitlab-ce.js';
import { deployContainer, destroyContainer } from './deploy/container.js';

const execFileAsync = promisify(execFile);

const TF_BACKEND_SCHEMA_PREFIX = process.env.TF_BACKEND_PG_SCHEMA_PREFIX || 'tf_state';

// F-P2-007: safe input validators for values that reach remote SSH commands.
const HOSTNAME_REGEX = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$/;

function isValidHostname(value: string): boolean {
  if (!value || value.length > 253) return false;
  return HOSTNAME_REGEX.test(value);
}

function isValidHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !!url.hostname;
  } catch {
    return false;
  }
}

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
      await logger.info(`Deploying ${definition.name} without Terraform (existing VM import)...`);
      await this.deployWithoutTerraform(service, definition, provider, logger);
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

    // 1. Prepare workspace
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

    // 2. Configure remote PostgreSQL backend for state locking/versioning (F-P1-001)
    const stateSchema = `${TF_BACKEND_SCHEMA_PREFIX}_${service.id}`;
    await runner.writeBackendConfig(workspacePath, stateSchema);

    // 3. Write provider configuration (SSH access to Proxmox host)
    await writeProviderConfig(workspacePath, provider);

    // 3. Generate ephemeral SSH key pair(s) — one per VM for multi-VM services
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

    try {
      // 4. Build terraform variables
      await logger.info('Generating terraform variables...');
      const serviceConfig = { ...config };

      // Load global SSH key if configured
      try {
        const globalKey = await getConfigService().getConfig<string>('deploy.globalSshKey');
        if (globalKey) serviceConfig._globalSshKey = globalKey;
      } catch {
        /* not configured */
      }

      // Game-server: fall back to global playit secret key if no per-deploy override
      if (service.catalogSlug === 'game-server' && !serviceConfig.playit_secret) {
        try {
          const globalPlayitKey = await getConfigService().getConfig<string>('playit.secretKey');
          if (globalPlayitKey) serviceConfig.playit_secret = globalPlayitKey;
        } catch {
          /* not configured */
        }
      }

      // Load org-level settings (domain, default gateway, subnet)
      const orgSettings = await getConfigService().getOrgSettings(service.orgId);

      // Auto-resolve apex dependency: if the service depends on 'apex', find the
      // deployed apex service automatically and fill in apex_db_ip / db_password.
      const hasApexDep = (definition.dependencies ?? []).includes('apex');
      if (hasApexDep) {
        let apexServiceId = serviceConfig.apex_service_id as string | undefined;
        if (!apexServiceId) {
          const apexService = await serviceRepository.findFirst({
            where: { orgId: service.orgId, catalogSlug: 'apex', status: 'RUNNING' },
            orderBy: { createdAt: 'desc' },
          });
          if (apexService) {
            apexServiceId = apexService.id;
            serviceConfig.apex_service_id = apexServiceId;
            // Auto-fill apex_db_ip from the apex service
            const apexIp =
              apexService.ipAddress ||
              ((apexService.outputs as Record<string, unknown>)?.db_vm_ip as string | undefined);
            if (apexIp && !serviceConfig.apex_db_ip) {
              serviceConfig.apex_db_ip = apexIp;
              await logger.info(`Auto-resolved apex_db_ip: ${apexIp}`);
            }
            await logger.info(`Auto-resolved apex service: ${apexService.name} (${apexServiceId})`);
          } else {
            await logger.warn('No running apex service found for dependency resolution');
          }
        }

        // Fetch workspace_password from the secrets manager if we have an apex service
        if (apexServiceId && !serviceConfig.db_password) {
          try {
            const secretsMgr = await getSecretsManager();
            if (secretsMgr) {
              const secrets = await secretsMgr.readServiceSecrets('apex', apexServiceId);
              if (secrets && secrets.workspace_password) {
                serviceConfig.db_password = secrets.workspace_password;
                await logger.info(
                  `Fetched CENTRAL schema password (workspace_password) from ${secretsMgr.backend}`
                );
              } else if (secrets && secrets.db_password) {
                serviceConfig.db_password = secrets.db_password;
                await logger.info(
                  `Fetched CENTRAL schema password (db_password) from ${secretsMgr.backend}`
                );
              } else {
                await logger.warn(
                  'No workspace_password or db_password found for the selected APEX service'
                );
              }
            }
          } catch (err: any) {
            await logger.warn(`Failed to fetch password from secrets manager: ${err.message}`);
          }
        }
      }

      // GitLab CE: auto-create Keycloak OIDC client and inject the client secret.
      if (service.catalogSlug === 'gitlab-ce' && !serviceConfig.keycloak_client_secret) {
        try {
          const oidcSecret = await configureKeycloakOidcForGitlab({
            orgId: service.orgId,
            serviceId: service.id,
            keycloakServiceId: serviceConfig.keycloak_service_id as string | undefined,
            keycloakRealm: serviceConfig.keycloak_realm as string | undefined,
            keycloakClientId: serviceConfig.keycloak_client_id as string | undefined,
            gitlabDomain: (serviceConfig.hostname as string | undefined) ?? 'gitlab.armands.dev',
            logger,
          });
          if (oidcSecret) {
            serviceConfig.keycloak_client_secret = oidcSecret;
            await logger.info('Injected Keycloak OIDC client secret into GitLab CE config');
          }
        } catch (err: any) {
          await logger.warn(`GitLab CE Keycloak OIDC setup failed: ${err.message}`);
        }
      }

      // GitLab Runner: auto-resolve GitLab CE service and fetch runner token.
      if (service.catalogSlug === 'gitlab-runner' && !serviceConfig.runner_token) {
        try {
          const runnerConfig = await fetchGitlabRunnerToken({
            orgId: service.orgId,
            gitlabCeServiceId: serviceConfig.gitlab_ce_service_id as string | undefined,
            logger,
          });
          if (runnerConfig) {
            serviceConfig.runner_token = runnerConfig.token;
            serviceConfig.gitlab_url = runnerConfig.gitlabUrl;
            await logger.info('Injected GitLab Runner token and URL into config');
          }
        } catch (err: any) {
          await logger.warn(`GitLab Runner token fetch failed: ${err.message}`);
        }
      }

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

      // Write terraform.tfvars.json (JSON format prevents HCL/YAML injection
      // via user-controlled string values; F-P2c-001)
      await runner.writeTfvars(workspacePath, tfvars);

      // 5. Terraform init
      await logger.info('Running terraform init...');
      await logger.progress(15);
      const initResult = await runner.init(workspacePath);
      if (!initResult.success) {
        throw new Error(`Terraform init failed: ${initResult.error}`);
      }

      // 6. Terraform apply
      await logger.info('Running terraform apply...');
      await logger.progress(30);
      const applyResult = await runner.apply(workspacePath);
      if (!applyResult.success) {
        throw new Error(`Terraform apply failed: ${applyResult.error}`);
      }
      await logger.progress(70);

      // F-P2-001: remove provider credential files as soon as terraform is done.
      await cleanupProviderCredentials(workspacePath).catch(() => {});

      // 7. Read outputs
      const outputs = await runner.getOutput(workspacePath);

      // 8. Extract IP address from outputs
      // APEX services emit web_vm_ip/db_vm_ip instead of vm_ip — the web VM is
      // the public face, so fall back to web_vm_ip (fixes CF DNS + Traefik
      // routing never running for apex).
      let ipAddress: string | null = null;
      const ipOutput =
        outputs['vm_ip'] ?? outputs['ip_address'] ?? outputs['public_ip'] ?? outputs['web_vm_ip'];
      if (ipOutput) {
        ipAddress =
          typeof ipOutput === 'object' && ipOutput !== null
            ? ((ipOutput as Record<string, unknown>).value as string)
            : String(ipOutput);
        if (ipAddress?.includes('/')) {
          ipAddress = ipAddress.split('/')[0];
        }
      }

      // Save VM ID and outputs early
      const vmIdOutput = outputs['vm_id'];
      const vmId = vmIdOutput
        ? typeof vmIdOutput === 'object' && vmIdOutput !== null
          ? Number((vmIdOutput as Record<string, unknown>).value)
          : Number(vmIdOutput)
        : null;

      await serviceRepository.update({
        where: { id: service.id },
        data: {
          outputs: outputs as object,
          ipAddress,
          ...(vmId && !isNaN(vmId) ? { vmId } : {}),
        },
      });

      // Register a shared Container Host record when this service is the platform
      // container host. Container-mode deployments look this up by serverId.
      if (definition.slug === 'container-host' && ipAddress) {
        const portRangeStart = Number(
          tfvars['port_range_start'] ?? serviceConfig.port_range_start ?? 20000
        );
        const portRangeEnd = Number(
          tfvars['port_range_end'] ?? serviceConfig.port_range_end ?? 29999
        );
        await containerHostRepository.upsert({
          where: { serverId: service.serverId },
          update: {
            name: service.name,
            ipAddress,
            portRangeStart,
            portRangeEnd,
            status: 'READY',
          },
          create: {
            orgId: service.orgId,
            serverId: service.serverId,
            name: service.name,
            ipAddress,
            portRangeStart,
            portRangeEnd,
            status: 'READY',
          },
        });
        await logger.info(`Container host ${service.name} registered and ready`);
      }

      // 9. Run postDeploy steps (collect credentials via SSH before key is destroyed)
      let collectedCredentials: Record<string, string> = {};
      if (definition.postDeploy?.length && ipAddress) {
        await logger.info('Collecting deployment credentials...');
        await logger.progress(80);

        const ephemeralKey = ephemeralKeys.has('')
          ? ephemeralKeys.get('')!
          : ephemeralKeys.values().next().value;
        if (ephemeralKey) {
          collectedCredentials = await runPostDeploy(
            definition.postDeploy,
            ipAddress,
            ephemeralKey,
            provider,
            logger
          );
        }
      }

      // 10. Store credentials (collected + generated passwords + user-provided secrets)
      const generatedPasswords: Record<string, string> = {};
      const varMapping = definition.terraform?.variableMapping ?? {};
      for (const variable of definition.variables ?? []) {
        if (variable.generate) {
          // Auto-generated: check both the original name and the mapped TF variable name
          const tfName = varMapping[variable.name] ?? variable.name;
          const value = tfvars[tfName] ?? tfvars[variable.name];
          if (value) {
            generatedPasswords[variable.name] = String(value);
          }
        } else if (variable.type === 'password' && !variable.generate) {
          // User-provided secrets (e.g. gemini_api_key): not auto-generated,
          // not passed to terraform, but still need to end up in OpenBao so
          // the agent can render them into local files on VMs. The user typed
          // them into the deploy form, so they live in effectiveConfig.
          const value = serviceConfig[variable.name];
          if (value) {
            generatedPasswords[variable.name] = String(value);
          }
        }
      }

      if (
        Object.keys(collectedCredentials).length > 0 ||
        Object.keys(generatedPasswords).length > 0
      ) {
        // Store generated/config secrets flat so OpenBao Agent templates can read
        // them directly as `.Data.data.<field>`. The UI still wraps them in
        // `_passwords` on read for display purposes.
        const allCreds = {
          ...collectedCredentials,
          ...generatedPasswords,
        };

        // Try the configured secrets manager first, fall back to local encrypted storage
        let secretsBackend = 'local';
        try {
          const secretsMgr = await getSecretsManager();
          if (secretsMgr) {
            await secretsMgr.writeServiceSecrets(
              service.catalogSlug,
              service.id,
              allCreds as Record<string, string>
            );
            secretsBackend = secretsMgr.backend;
            await logger.info(`Credentials stored in ${secretsMgr.backend}`);
          }
        } catch {
          // Fall back to local
        }

        if (secretsBackend === 'local') {
          const encrypted = await encryptAsync(JSON.stringify(allCreds));
          await serviceRepository.update({
            where: { id: service.id },
            data: { credentials: encrypted },
          });
          await logger.info('Credentials stored (encrypted)');
        }

        await serviceRepository.update({
          where: { id: service.id },
          data: { secretsBackend },
        });
      }

      // 11. Register with dynamic database credentials backend (Oracle DB services)
      await registerDynamicDatabase(service, definition, tfvars, outputs, logger);

      // 12. Install secrets backend agent on VMs
      try {
        await installSecretsAgent(service, outputs, ephemeralKeys, provider, logger, definition);
      } catch (err: any) {
        await logger.warn(
          `Secrets backend agent installation failed (non-critical): ${err.message}`
        );
      }

      // 13. Auto-configure OpenBao after deploy (save scoped token for orchestrator use)
      if (definition.slug === 'openbao' && ipAddress && collectedCredentials.init_output) {
        try {
          const initOutput = JSON.parse(collectedCredentials.init_output);
          if (initOutput.root_token) {
            const configService = getConfigService();
            const { OpenBaoClient } = await import('./openbao.js');
            const url = `https://${ipAddress}:8200`;
            const tempClient = new OpenBaoClient({ url, token: initOutput.root_token });
            const scopedToken = await tempClient.ensureOrchestratorToken();
            await configService.setConfig(
              'secrets.openbao',
              { url, token: scopedToken ?? initOutput.root_token },
              true
            );
            await logger.info('OpenBao auto-configured as secrets backend');
          }
        } catch (err: any) {
          await logger.warn(`OpenBao auto-config failed (non-critical): ${err.message}`);
        }
      }

      // 14. Auto-configure Keycloak after deploy
      if (definition.slug === 'keycloak' && ipAddress) {
        try {
          const keycloakOutputs = outputs as Record<string, unknown>;
          const adminUserOutput = keycloakOutputs.admin_user;
          const adminUser =
            (typeof adminUserOutput === 'object' && adminUserOutput !== null
              ? (adminUserOutput as Record<string, unknown>).value
              : adminUserOutput) ?? 'admin';
          const adminPassword = generatedPasswords['admin_password'] || '';
          const realm = String(tfvars['keycloak_realm'] || 'homelab');
          const clientId = String(
            tfvars['keycloak_orchestrator_client_id'] ||
              tfvars['keycloak_client_id'] ||
              'homelab-orchestrator'
          );

          if (adminPassword) {
            const configService = getConfigService();
            const orgDomain = await configService.getOrgDomain(service.orgId);
            const issuerUrl = orgDomain
              ? `https://auth.${orgDomain}/realms/${realm}`
              : `http://${ipAddress}:8080/realms/${realm}`;

            await configService.setConfig(
              'auth.keycloak',
              {
                enabled: false,
                issuerUrl,
                clientId,
                adminUrl: `http://${ipAddress}:8080`,
                adminUser,
                adminPassword,
                realm,
              },
              true
            );

            await logger.info(`Keycloak auth pre-configured: ${issuerUrl} (client: ${clientId})`);
          }
        } catch (err: any) {
          await logger.warn(`Keycloak auto-config failed (non-critical): ${err.message}`);
        }
      }

      // 15. Auto-configure Traefik to route back to orchestrator after Traefik deploy
      if (definition.slug === 'traefik' && ipAddress) {
        try {
          const orchestratorUrl = (process.env.ORCHESTRATOR_API_URL || '').replace(/\/api\/?$/, '');
          if (orchestratorUrl && isValidHttpsUrl(orchestratorUrl)) {
            const ephemeralKey = ephemeralKeys.values().next().value;
            const vmKeyPath = ephemeralKey?.privateKeyPath || PROVIDER_KEY_PATH;
            const jumpHost = (provider.credentials as Record<string, unknown>)?.sshJumpHost as
              string | undefined;
            const providerKey = await resolveProviderKeyPath(workspacePath);
            const sshArgs = buildSshArgs(vmKeyPath, jumpHost, providerKey);

            const orgDomain = await getConfigService().getOrgDomain(service.orgId);
            if (!orgDomain || !isValidHostname(orgDomain)) {
              await logger.warn('Traefik auto-config skipped: invalid or missing org domain');
            } else {
              // Update HTTP provider URL — pass the URL as a base64-encoded env var
              // so the remote shell never interpolates it directly (F-P2-007).
              const orchUrlB64 = Buffer.from(`${orchestratorUrl}/api/traefik/config`).toString(
                'base64'
              );
              await execFileAsync('ssh', [
                ...sshArgs,
                `deploy@${ipAddress}`,
                `ORCH_URL_B64='${orchUrlB64}' bash -c 'url=$(echo "$ORCH_URL_B64" | base64 -d); sudo sed -i "s|endpoint:.*api/traefik/config.*|endpoint: \"$url\"|" /etc/traefik/traefik.yml'`,
              ]);

              // Add orchestrator route — write via a remote script that receives
              // the orchestrator URL and domain as arguments instead of interpolating
              // them into a here-document.
              const routeYaml = [
                'http:',
                '  routers:',
                '    orchestrator:',
                `      rule: "Host(\`orchestrator.${orgDomain}\`)"`,
                '      service: orchestrator',
                '      entryPoints:',
                '        - websecure',
                '      tls: {}',
                '  services:',
                '    orchestrator:',
                '      loadBalancer:',
                '        servers:',
                `          - url: ${orchestratorUrl}`,
              ].join('\n');

              await execFileAsync('ssh', [
                ...sshArgs,
                `deploy@${ipAddress}`,
                `cat <<'YAMLEOF' | sudo tee /etc/traefik/dynamic/orchestrator.yml > /dev/null && sudo systemctl restart traefik\n${routeYaml}\nYAMLEOF`,
              ]);

              await logger.info('Traefik auto-configured: HTTP provider + orchestrator route');
            }

            // Configure cloudflared tunnel
            try {
              await installCloudflared(sshArgs, ipAddress, logger, service.orgId);
            } catch (err: any) {
              await logger.warn(`Cloudflared setup failed (non-critical): ${err.message}`);
            }
          }
        } catch (err: any) {
          await logger.warn(`Traefik auto-config failed (non-critical): ${err.message}`);
        }
      }

      // 16. Auto-configure Cloudflare DNS + tunnel ingress for non-Traefik services
      // (skip when the service handles its own external access, e.g. game-server via playit)
      if (ipAddress && definition.slug !== 'traefik' && !definition.skipCloudflareDns) {
        try {
          await configureServiceDns(service, definition, ipAddress, logger);
        } catch (err: any) {
          await logger.warn(`CF auto-config failed (non-critical): ${err.message}`);
        }
      }

      // 17. Game-server: deferred plugin/mod install.
      //
      // We don't pass SPIGET_RESOURCES / MODRINTH_PROJECTS to the itzg image
      // anymore because its strict version-compat check crashes the container
      // whenever a picked plugin hasn't declared compat with the latest MC
      // drop. Instead, the orchestrator waits for the server to boot once,
      // then runs its own permissive installer (strict → fall back to
      // newest release) over SSH.
      if (ipAddress && service.catalogSlug === 'game-server') {
        const spigetIds = String(serviceConfig.spiget_plugins ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const modrinthIds = String(serviceConfig.modrinth_projects ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const totalPicks = spigetIds.length + modrinthIds.length;

        if (totalPicks > 0) {
          try {
            const {
              waitForServerReady,
              installPlugin,
              acceptBluemapDownloadIfPresent,
              parsePluginChecksums,
            } = await import('./game-plugins.js');
            const target = {
              ip: ipAddress,
              jumpHost: creds.sshJumpHost ? String(creds.sshJumpHost) : undefined,
            };
            // F-P2-010: allow pinning plugin checksums in service config.
            const spigetChecksums = parsePluginChecksums(
              serviceConfig.spiget_plugin_checksums as string | undefined
            );
            const modrinthChecksums = parsePluginChecksums(
              serviceConfig.modrinth_project_checksums as string | undefined
            );
            await logger.info(
              `Waiting for game-server to finish first boot before installing ${totalPicks} plugin(s)…`
            );
            const ready = await waitForServerReady(target, 600);
            if (!ready) {
              await logger.warn(
                'game-server did not finish first boot in time — skipping plugin install. You can install them later from the service detail page.'
              );
            } else {
              const gameType =
                typeof serviceConfig.game_type === 'string' ? serviceConfig.game_type : undefined;
              let bluemapInstalled = false;
              for (const id of modrinthIds) {
                try {
                  const r = await installPlugin(target, 'modrinth', id, {
                    gameType,
                    sha256: modrinthChecksums.get(id.toLowerCase()),
                  });
                  await logger.info(`Installed modrinth:${id} → ${r.filename} (${r.kind})`);
                  if (
                    id.toLowerCase() === 'bluemap' ||
                    r.filename.toLowerCase().includes('bluemap')
                  ) {
                    bluemapInstalled = true;
                  }
                } catch (err: any) {
                  await logger.warn(`Failed to install modrinth:${id} — ${err.message}`);
                }
              }
              for (const id of spigetIds) {
                try {
                  const r = await installPlugin(target, 'spiget', id, {
                    gameType,
                    sha256: spigetChecksums.get(id.toLowerCase()),
                  });
                  await logger.info(`Installed spiget:${id} → ${r.filename}`);
                  if (r.filename.toLowerCase().includes('bluemap')) {
                    bluemapInstalled = true;
                  }
                } catch (err: any) {
                  await logger.warn(`Failed to install spiget:${id} — ${err.message}`);
                }
              }
              // Bluemap refuses to start without an explicit accept-download in
              // its core.conf (Mojang EULA on the client jar it pulls). It only
              // writes that config on its first failed startup, so we have to
              // wait for the file to appear, patch it, and bounce the server.
              if (bluemapInstalled) {
                try {
                  await logger.info(
                    'Bluemap detected — accepting Mojang client download in core.conf and restarting…'
                  );
                  const patched = await acceptBluemapDownloadIfPresent(target);
                  if (patched) {
                    await logger.info(
                      'Bluemap accept-download set, server restarted. The map will render in the background.'
                    );
                  } else {
                    await logger.warn(
                      'Bluemap config did not appear in time. You may need to set accept-download: true manually.'
                    );
                  }
                } catch (err: any) {
                  await logger.warn(`Bluemap auto-config failed (non-critical): ${err.message}`);
                }
              }
            }
          } catch (err: any) {
            await logger.warn(`Plugin install step failed (non-critical): ${err.message}`);
          }
        }
      }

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
   * Deploy a service without Terraform — used for importing existing VMs.
   * Only queries the provider API and updates the service record.
   */
  private async deployWithoutTerraform(
    service: Service,
    definition: ServiceDefinition,
    provider: Provider,
    logger: JobLogger
  ): Promise<void> {
    const config = (service.config as Record<string, unknown>) || {};
    const vmId = Number(config.vm_id);
    if (!vmId || isNaN(vmId)) {
      throw new Error('Missing or invalid vm_id in service config for imported VM');
    }

    await logger.info(`Importing existing VM ${vmId} from ${provider.type}...`);
    await logger.progress(30);

    const infra = createProvider(provider.type, provider.credentials as Record<string, unknown>);
    try {
      const vm = await infra.getVM(String(vmId));
      await logger.progress(60);

      let ipAddress = (config.ip_address as string) || null;
      if (!ipAddress) {
        ipAddress = await infra.getVMIP(String(vmId));
      }
      await logger.progress(80);

      const outputs: Record<string, unknown> = {
        vm_id: vmId,
        _vmConfig: {
          cores: vm.config.cores,
          memory: vm.config.memory,
          sockets: vm.config.sockets,
          disks: vm.config.disks,
          status: vm.status,
          node: vm.node,
          type: vm.type,
        },
      };

      await serviceRepository.update({
        where: { id: service.id },
        data: {
          vmId,
          ipAddress,
          status: vm.status === 'running' ? 'RUNNING' : 'STOPPED',
          outputs: outputs as object,
        },
      });

      await logger.info(`Imported VM ${vmId} (${vm.name}) with IP ${ipAddress ?? 'unknown'}`);
      await logger.progress(100);
    } finally {
      infra.disconnect();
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
    let tfDestroyed = false;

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
    } else {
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
      const { getServiceDefinition } = await import('./catalog.js');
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
          tfDestroyed = true;
        } else {
          await logger.warn(`Terraform destroy failed: ${result.error}`);
        }
      } finally {
        for (const key of destroyKeys.values()) {
          await cleanupEphemeralKeyPair(key.privateKeyPath);
        }
        // F-P2-001: remove provider credential files after destroy.
        await cleanupProviderCredentials(service.tfStatePath).catch(() => {});
      }
    }

    // Fallback: destroy VM(s) directly via Proxmox API.
    // Skip for terraform-less services (imported VMs) — only the record should be deleted.
    const { getServiceDefinition: getFallbackDef } = await import('./catalog.js');
    const fallbackDef = await getFallbackDef(service.catalogSlug);
    if (!tfDestroyed && provider.type === 'PROXMOX' && fallbackDef?.terraform) {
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

      if (vmIds.size > 0) {
        await logger.info(
          `Falling back to Proxmox API to destroy ${vmIds.size} VM(s): ${[...vmIds].join(', ')}...`
        );
        await logger.progress(60);
        for (const vmId of vmIds) {
          await this.destroyViaProxmox(provider, vmId, logger);
        }
      }
    }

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
          const { invalidateAuthModeCache } = await import('../middleware/auth.js');
          await invalidateAuthModeCache();
          await logger.info('Keycloak auth disabled — reverted to bootstrap mode');
        }
      } catch (err: any) {
        await logger.warn(`Failed to disable Keycloak auth: ${err.message}`);
      }
    }

    // Clean up Cloudflare DNS + tunnel ingress (skip if the service opted out)
    const { getServiceDefinition: getDef } = await import('./catalog.js');
    const cleanupDef = await getDef(service.catalogSlug);
    if (!cleanupDef?.skipCloudflareDns) {
      try {
        await cleanupServiceDns(service, logger);
      } catch (err: any) {
        await logger.warn(`CF cleanup failed (non-critical): ${err.message}`);
      }
    }

    // Clean up service record
    await serviceRepository.delete({ where: { id: service.id } });

    await logger.info('Service destroyed');
    await logger.progress(100);
  }

  /**
   * Destroy a VM directly via Proxmox API (fallback when terraform state is unavailable).
   */
  private async destroyViaProxmox(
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
}

// Singleton
let deployEngine: DeployEngine | null = null;

export function getDeployEngine(): DeployEngine {
  if (!deployEngine) {
    deployEngine = new DeployEngine();
  }
  return deployEngine;
}
