import type { Service, Provider } from '../generated/prisma/client.js';
import * as fs from 'fs/promises';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { prisma } from '../lib/prisma.js';
import { TerraformRunner } from './terraform/runner.js';
import { JobLogger } from '../jobs/log.js';
import { generateEphemeralKeyPair, generateEphemeralKeyPairs, cleanupEphemeralKeyPair, type EphemeralKeyPair } from './ssh-keygen.js';
import { encrypt, getConfigService } from './config.js';
import type { ServiceDefinition } from './catalog.js';
import { getOpenBaoClient, extractSecrets } from './openbao.js';
import { getOpenBaoDatabaseService } from './openbao-database.js';

const execFileAsync = promisify(execFile);
const PROVIDER_KEY_PATH = '/run/secrets/ssh_key';

/**
 * Build SSH args for connecting to a deployed VM.
 *
 * @param vmKeyPath - SSH private key that the VM's deploy user accepts (ephemeral or provider key)
 * @param jumpHost - Optional bastion/jump host (e.g. "root@192.168.1.156")
 * @param providerKeyPath - Key for the jump host (defaults to mounted provider key)
 */
function buildSshArgs(
  vmKeyPath: string,
  jumpHost?: string,
  providerKeyPath = PROVIDER_KEY_PATH,
): string[] {
  const args = [
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=/dev/null',
    '-o', 'ConnectTimeout=10',
    '-o', 'BatchMode=yes',
    '-i', vmKeyPath,
  ];

  if (jumpHost) {
    args.push('-o', `ProxyCommand=ssh -i ${providerKeyPath} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -W %h:%p ${jumpHost}`);
  }

  return args;
}

/**
 * Resolve the provider (bastion) SSH key path.
 * Prefers mounted secret, falls back to key stored in workspace.
 */
async function resolveProviderKeyPath(workspaceFallbackDir?: string): Promise<string> {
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

    // Save workspace path early so destroy can find terraform state if deploy fails midway
    await prisma.service.update({
      where: { id: service.id },
      data: { tfStatePath: workspacePath },
    });

    // 2. Write provider configuration (SSH access to Proxmox host)
    await this.writeProviderConfig(workspacePath, provider);

    // 3. Generate ephemeral SSH key pair(s) — one per VM for multi-VM services
    const config = (service.config as Record<string, unknown>) || {};
    const vmPrefixes = this.getVmPrefixes(definition, config);
    let ephemeralKeys: Map<string, EphemeralKeyPair>;

    if (vmPrefixes.length > 0) {
      await logger.info(`Generating ${vmPrefixes.length} ephemeral SSH key pairs (${vmPrefixes.join(', ')})...`);
      ephemeralKeys = await generateEphemeralKeyPairs(workspacePath, vmPrefixes);
    } else {
      await logger.info('Generating ephemeral SSH key pair...');
      const key = await generateEphemeralKeyPair(workspacePath);
      ephemeralKeys = new Map([['', key]]);
    }

    // 4. Write tfvars
    await logger.info('Generating terraform variables...');
    await logger.progress(10);
    // Inject global SSH key if configured
    const serviceConfig = { ...(service.config as Record<string, unknown>) };
    try {
      const globalKey = await getConfigService().getConfig<string>('deploy.globalSshKey');
      if (globalKey) serviceConfig._globalSshKey = globalKey;
    } catch { /* not configured */ }

    // Load org-level settings (domain, default gateway, subnet)
    const orgSettings = await getConfigService().getOrgSettings(service.orgId);

    const tfvars = this.buildTfVars(
      definition,
      serviceConfig,
      provider,
      ephemeralKeys,
      orgSettings,
    );

    // Inject bastion key path (Proxmox host SSH key, NOT the ephemeral VM key)
    // The Terraform remote-exec provisioner uses Go's SSH library which may not
    // support OpenSSH format keys. We convert to PEM format using ssh-keygen.
    const creds = provider.credentials as Record<string, unknown>;
    if (provider.type === 'PROXMOX' && creds.sshJumpHost) {
      const mountedKey = '/run/secrets/ssh_key';
      const bastionKeyPath = path.join(workspacePath, '.bastion-key');
      try {
        await fs.access(mountedKey);
        // Copy and convert to PEM format for Go SSH compatibility
        await fs.copyFile(mountedKey, bastionKeyPath);
        await fs.chmod(bastionKeyPath, 0o600);
        try {
          await execFileAsync('ssh-keygen', ['-p', '-m', 'PEM', '-f', bastionKeyPath, '-N', '', '-P', '']);
        } catch {
          // If conversion fails (already PEM or no passphrase change needed), use as-is
        }
        tfvars['ssh_bastion_key_path'] = bastionKeyPath;
      } catch {
        if (creds.sshPrivateKey) {
          tfvars['ssh_bastion_key_path'] = path.join(workspacePath, '.proxmox-ssh-key');
        }
      }
    }

    // Inject orchestrator API URL for services that need callback (e.g., Traefik HTTP provider)
    if (process.env.ORCHESTRATOR_API_URL && definition.terraform?.injectOrchestratorUrl) {
      tfvars['orchestrator_api_url'] = process.env.ORCHESTRATOR_API_URL;
    }

    // Inject playit.gg secret for game servers (from global Settings)
    if (service.catalogSlug === 'game-server' && !tfvars['playit_secret']) {
      try {
        const playitSecret = await getConfigService().getConfig<string>('playit.secretKey');
        if (playitSecret) tfvars['playit_secret'] = playitSecret;
      } catch { /* not configured */ }
    }

    // Inject software version from centralized versions.json
    if (!tfvars['software_version']) {
      try {
        const versionsPath = path.join(
          path.dirname(new URL(import.meta.url).pathname),
          '../../../../../packages/services/versions.json',
        );
        const versions = JSON.parse(await fs.readFile(versionsPath, 'utf-8'));
        if (versions[service.catalogSlug]) {
          tfvars['software_version'] = versions[service.catalogSlug];
        }
      } catch { /* versions.json missing or unreadable — use Terraform defaults */ }
    }

    await runner.writeTfvars(workspacePath, tfvars);

    try {
      // 5. Init
      await logger.info('Running terraform init...');
      await logger.progress(15);
      const initResult = await runner.init(workspacePath);
      if (!initResult.success) {
        throw new Error(`Terraform init failed: ${initResult.error}`);
      }

      // 6. Apply
      await logger.info('Running terraform apply...');
      await logger.progress(30);
      const applyResult = await runner.apply(workspacePath);
      if (!applyResult.success) {
        throw new Error(`Terraform apply failed: ${applyResult.error}`);
      }

      // 7. Read outputs
      await logger.info('Reading terraform outputs...');
      await logger.progress(90);
      const outputs = await runner.getOutput(workspacePath);

      // 8. Extract IP and VM ID from outputs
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

      // Save VM ID and outputs early so destroy can use Proxmox API fallback if later steps fail
      await prisma.service.update({
        where: { id: service.id },
        data: {
          vmId,
          ipAddress,
          outputs: outputs as any,
        },
      });

      // 9. Run postDeploy steps (collect credentials via SSH before key is destroyed)
      let encryptedCredentials: string | null = null;
      // For postDeploy SSH, use the first available ephemeral key
      const firstKey = ephemeralKeys.values().next().value!;
      if (definition.postDeploy?.length && ipAddress) {
        await logger.info('Running post-deploy credential collection...');
        await logger.progress(92);
        const creds = await this.runPostDeploy(
          definition.postDeploy,
          ipAddress,
          firstKey,
          provider,
          logger,
        );
        if (Object.keys(creds).length > 0) {
          encryptedCredentials = encrypt(JSON.stringify(creds));
          await logger.info(`Collected ${Object.keys(creds).length} credential(s)`);
        }
      }

      // 10. Store secrets in OpenBao (REQUIRED — no local fallback)
      const secretsBackend: 'openbao' | 'local' = 'openbao';
      const isOpenBaoService = definition.slug === 'openbao';

      // Collect all password-type variables from effective config
      const effectiveConfig = { ...config };
      for (const variable of definition.variables ?? []) {
        if (variable.generate && !effectiveConfig[variable.name]) {
          const tfVarName = definition.terraform?.variableMapping?.[variable.name] ?? variable.name;
          if (tfvars[tfVarName] !== undefined) {
            effectiveConfig[variable.name] = tfvars[tfVarName];
          }
        }
      }
      const secrets = extractSecrets(definition, effectiveConfig);

      // Also include postDeploy-collected credentials
      if (encryptedCredentials) {
        const postDeployCreds = JSON.parse(
          (await import('./config.js')).decrypt(encryptedCredentials),
        );
        for (const [k, v] of Object.entries(postDeployCreds)) {
          secrets[`_postdeploy_${k}`] = typeof v === 'string' ? v : JSON.stringify(v);
        }
        // Clear the temporary encrypted credentials — secrets go to OpenBao only
        encryptedCredentials = null;
      }

      if (Object.keys(secrets).length > 0) {
        if (isOpenBaoService) {
          // OpenBao stores its own credentials locally (bootstrap — it can't write to itself)
          const { encrypt } = await import('./config.js');
          encryptedCredentials = encrypt(JSON.stringify(secrets));
          await logger.info(`Stored ${Object.keys(secrets).length} OpenBao bootstrap secret(s) locally`);
        } else {
          // Try to store in OpenBao — required for services that actually generated passwords
          const bao = await getOpenBaoClient();
          const hasActualPasswords = Object.keys(secrets).some(k =>
            k.toLowerCase().includes('password') || k.toLowerCase().includes('secret')
          );
          if (!bao) {
            if (hasActualPasswords) {
              throw new Error('OpenBao is not configured. Deploy an OpenBao instance first and configure it in Settings → Secrets Backend.');
            }
            await logger.info('OpenBao not configured — no password secrets to store for this service');
          } else {
            const health = await bao.healthCheck();
            if (!health.healthy) {
              if (hasActualPasswords) {
                throw new Error(`OpenBao is not healthy (${health.error}). Ensure OpenBao is running and unsealed before deploying services.`);
              }
              await logger.info(`OpenBao not healthy — no password secrets to store for this service`);
            } else {
              await bao.writeServiceSecrets(service.catalogSlug, service.id, secrets);
              await logger.info(`Stored ${Object.keys(secrets).length} secret(s) in OpenBao`);
            }
          }
        }
      }

      // 11. Register database with OpenBao Database Engine (if applicable)
      await this.registerWithDatabaseEngine(service, definition, tfvars, outputs, logger);

      // 12. Install OpenBao Agent on VMs (if OpenBao available and not self)
      if (secretsBackend === 'openbao' && !isOpenBaoService) {
        await this.installOpenBaoAgent(service, definition, outputs, ephemeralKeys, provider, logger);
      }

      // 13. Update service
      await prisma.service.update({
        where: { id: service.id },
        data: {
          status: 'RUNNING',
          ipAddress,
          vmId,
          outputs: outputs as any,
          credentials: encryptedCredentials,
          secretsBackend: isOpenBaoService ? 'local' : secretsBackend,
          tfStatePath: workspacePath,
        },
      });

      // 14. Auto-configure OpenBao secrets backend after deploy
      if (isOpenBaoService && ipAddress) {
        try {
          const { getConfigService } = await import('./config.js');
          const configService = getConfigService();
          const baoUrl = `https://${ipAddress}:8200`;

          // Try to auto-detect the deployed OpenBao
          const { OpenBaoClient } = await import('./openbao.js');

          // Read root token from credentials
          let rootToken = '';
          if (encryptedCredentials) {
            try {
              const { decrypt } = await import('./config.js');
              const creds = JSON.parse(decrypt(encryptedCredentials));
              rootToken = creds._postdeploy_root_token || creds.root_token || '';
            } catch { /* credentials not available yet */ }
          }

          if (rootToken) {
            const client = new OpenBaoClient({ url: baoUrl, token: rootToken });
            const health = await client.healthCheck();
            if (health.healthy) {
              await configService.setConfig('secrets.openbao', {
                url: baoUrl,
                token: rootToken,
              }, true);
              await logger.info(`OpenBao auto-configured: ${baoUrl} (v${health.version})`);
            }
          } else {
            await logger.info('OpenBao deployed — configure in Settings → Secrets Backend');
          }
        } catch (err: any) {
          await logger.warn(`OpenBao auto-config failed: ${err.message}`);
        }
      }

      // 15. Auto-configure Keycloak auth after Keycloak service deploy
      if (definition.slug === 'keycloak') {
        try {
          const keycloakUrl = (outputs as any)?.keycloak_url?.value || (outputs as any)?.url?.value;
          const realm = (config as any).realm || (config as any).keycloak_realm || 'homelab';
          const clientId = (config as any).orchestrator_client_id || 'homelab-orchestrator';
          if (keycloakUrl) {
            const issuerUrl = `${keycloakUrl}/realms/${realm}`;
            const { ConfigService } = await import('./config.js');
            const configService = new ConfigService();

            // Don't enable yet — wait for the OIDC discovery to be accessible
            // The Traefik route may not be ready yet
            await configService.setConfig('auth.keycloak', {
              enabled: false,  // Admin must verify and enable manually
              issuerUrl,
              clientId,
              realm,
            }, true);

            await logger.info(`Keycloak auth pre-configured: ${issuerUrl} (client: ${clientId})`);
            await logger.info('The realm, client, and admin user were auto-configured by the provisioner.');
            await logger.info('Enable Keycloak auth in Settings → Authentication when ready.');
          }
        } catch (err: any) {
          await logger.warn(`Keycloak auto-config failed (non-critical): ${err.message}`);
        }
      }

      // 16. Auto-configure Traefik to route back to orchestrator after Traefik deploy
      if (definition.slug === 'traefik' && ipAddress) {
        try {
          const orchestratorUrl = (process.env.ORCHESTRATOR_API_URL || '').replace(/\/api\/?$/, '');
          if (orchestratorUrl) {
            const ephemeralKey = ephemeralKeys.values().next().value;
            const vmKeyPath = ephemeralKey?.privateKeyPath || PROVIDER_KEY_PATH;
            const jumpHost = (provider.credentials as any)?.sshJumpHost;
            const providerKey = await resolveProviderKeyPath(workspacePath);
            const sshArgs = buildSshArgs(vmKeyPath, jumpHost, providerKey);

            // Update HTTP provider URL
            await execFileAsync('ssh', [
              ...sshArgs,
              `deploy@${ipAddress}`,
              `sudo sed -i 's|endpoint:.*api/traefik/config.*|endpoint: "${orchestratorUrl}/api/traefik/config"|' /etc/traefik/traefik.yml`,
            ]);

            // Add orchestrator route
            const orgDomain = await getConfigService().getOrgDomain(service.orgId);
            const routeYaml = `http:\\n  routers:\\n    orchestrator:\\n      rule: Host(\\\`orchestrator.${orgDomain || 'localhost'}\\\`)\\n      service: orchestrator\\n      entryPoints:\\n        - websecure\\n      tls: {}\\n  services:\\n    orchestrator:\\n      loadBalancer:\\n        servers:\\n          - url: ${orchestratorUrl}`;

            await execFileAsync('ssh', [
              ...sshArgs,
              `deploy@${ipAddress}`,
              `echo -e '${routeYaml}' | sudo tee /etc/traefik/dynamic/orchestrator.yml > /dev/null && sudo systemctl restart traefik`,
            ]);

            await logger.info('Traefik auto-configured: HTTP provider + orchestrator route');

            // Configure cloudflared tunnel if CF is set up
            const configService = getConfigService();
            const cfConfig = await configService.getConfig<Record<string, any>>('cloudflare.config');
            await logger.info(`CF config check: tunnelId=${!!cfConfig?.tunnelId}, accountId=${!!cfConfig?.accountId}`);
            if (cfConfig?.tunnelId && cfConfig?.accountId) {
              try {
                const cfToken = await configService.getConfig<string>('cloudflare.apiToken');
                await logger.info(`CF API token: ${cfToken ? 'found' : 'missing'}`);
                if (cfToken) {
                  const { CloudflareClient } = await import('./cloudflare.js');
                  const cf = new CloudflareClient(cfToken);
                  const tunnelToken = await cf.getTunnelToken(cfConfig.accountId, cfConfig.tunnelId);

                  // Install cloudflared binary
                  const installResult = await execFileAsync('ssh', [
                    ...sshArgs,
                    `deploy@${ipAddress}`,
                    'if ! command -v cloudflared &>/dev/null; then ' +
                    'curl -fSL -o /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && ' +
                    'sudo install -m 755 /tmp/cloudflared /usr/local/bin/cloudflared && rm -f /tmp/cloudflared && ' +
                    'echo "cloudflared installed"; else echo "cloudflared already installed"; fi',
                  ], { timeout: 120000 });
                  await logger.info(installResult.stdout.trim() || 'cloudflared install step done');

                  // Verify binary exists
                  await execFileAsync('ssh', [
                    ...sshArgs,
                    `deploy@${ipAddress}`,
                    '/usr/local/bin/cloudflared --version',
                  ], { timeout: 10000 });

                  // Install as systemd service using cloudflared's built-in command
                  await execFileAsync('ssh', [
                    ...sshArgs,
                    `deploy@${ipAddress}`,
                    `sudo /usr/local/bin/cloudflared service install ${tunnelToken}`,
                  ], { timeout: 30000 });

                  // Ensure the service is running
                  await execFileAsync('ssh', [
                    ...sshArgs,
                    `deploy@${ipAddress}`,
                    'sudo systemctl enable --now cloudflared 2>/dev/null || sudo systemctl restart cloudflared',
                  ], { timeout: 15000 });

                  await logger.info(`Cloudflared configured: tunnel ${cfConfig.tunnelName || cfConfig.tunnelId}`);
                }
              } catch (err: any) {
                await logger.warn(`Cloudflared setup failed (non-critical): ${err.message}`);
              }
            }
          }
        } catch (err: any) {
          await logger.warn(`Traefik auto-config failed (non-critical): ${err.message}`);
        }
      }

      // 17. Auto-configure Cloudflare: DNS CNAME + tunnel ingress rule
      if (ipAddress && definition.slug !== 'traefik') {
        try {
          const configService = getConfigService();
          const cfConfig = await configService.getConfig<Record<string, any>>('cloudflare.config');

          if (cfConfig?.zoneId && cfConfig?.tunnelId && cfConfig?.accountId) {
            const { CloudflareClient } = await import('./cloudflare.js');
            const cfToken = await configService.getConfig<string>('cloudflare.apiToken');
            if (cfToken) {
              const cf = new CloudflareClient(cfToken);
              const orgDomain = await configService.getOrgDomain(service.orgId);

              if (orgDomain) {
                // Determine hostname and backend URL
                const serviceConfig = service.config as Record<string, any> | null;
                const hostname = serviceConfig?.hostname || `${definition.slug}.${orgDomain}`;
                const backendPort = this.getServicePort(definition.slug);
                const backendUrl = `http://${ipAddress}:${backendPort}`;

                // 1. DNS CNAME → tunnel
                try {
                  await cf.createCnameDnsRecord(cfConfig.zoneId, hostname, cfConfig.tunnelId);
                  await logger.info(`CF DNS: ${hostname} → tunnel`);
                } catch (err: any) {
                  // Record may already exist
                  if (!err.message?.includes('already exists')) throw err;
                  await logger.info(`CF DNS: ${hostname} already exists`);
                }

                // 2. Tunnel ingress rule (skip if wildcard exists)
                const tunnelCfg = await cf.getTunnelConfig(cfConfig.accountId, cfConfig.tunnelId);
                const hasWildcard = tunnelCfg.ingress?.some(
                  (r: any) => r.hostname === `*.${orgDomain}`,
                );
                if (!hasWildcard) {
                  const added = await cf.addIngressRule(
                    cfConfig.accountId, cfConfig.tunnelId, hostname, backendUrl,
                  );
                  if (added) await logger.info(`CF tunnel ingress: ${hostname} → ${backendUrl}`);
                }

                // Extra entries for multi-subdomain services
                if (definition.slug === 'prometheus') {
                  const grafanaHost = `grafana.${orgDomain}`;
                  try {
                    await cf.createCnameDnsRecord(cfConfig.zoneId, grafanaHost, cfConfig.tunnelId);
                  } catch { /* may exist */ }
                  if (!hasWildcard) {
                    await cf.addIngressRule(
                      cfConfig.accountId, cfConfig.tunnelId, grafanaHost, `http://${ipAddress}:3000`,
                    );
                  }
                }
                if (definition.slug === 'keycloak') {
                  const authHost = `auth.${orgDomain}`;
                  try {
                    await cf.createCnameDnsRecord(cfConfig.zoneId, authHost, cfConfig.tunnelId);
                  } catch { /* may exist */ }
                  if (!hasWildcard) {
                    await cf.addIngressRule(
                      cfConfig.accountId, cfConfig.tunnelId, authHost, `http://${ipAddress}:8080`,
                    );
                  }
                }
              }
            }
          }
        } catch (err: any) {
          await logger.warn(`CF auto-config failed (non-critical): ${err.message}`);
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
   * Destroy a deployed service.
   * Tries terraform destroy first, falls back to Proxmox API if that fails.
   */
  async destroy(service: Service, provider: Provider, logger: JobLogger): Promise<void> {
    let tfDestroyed = false;

    let workspaceExists = false;
    if (service.tfStatePath) {
      try {
        await fs.access(service.tfStatePath);
        workspaceExists = true;
      } catch {
        await logger.warn(`Workspace not found at ${service.tfStatePath} — skipping terraform destroy`);
      }
    }

    if (!service.tfStatePath || !workspaceExists) {
      await logger.warn('No terraform state path found — skipping terraform destroy');
    } else {
      const tfEnv = this.buildTfEnv(provider);
      const runner = new TerraformRunner(tfEnv);

      runner.on('log', (entry) => {
        logger.log(entry.level, entry.message).catch(() => {});
      });

      // Regenerate provider config (credentials may have changed since deploy)
      await this.writeProviderConfig(service.tfStatePath, provider);

      // Generate ephemeral key(s) for destroy (provisioners may need them for dependency graph)
      // Read service definition to detect multi-VM prefixes
      const { getServiceDefinition } = await import('./catalog.js');
      const destroyDef = await getServiceDefinition(service.catalogSlug);
      const destroyConfig = (service.config as Record<string, unknown>) || {};
      const destroyPrefixes = destroyDef ? this.getVmPrefixes(destroyDef, destroyConfig) : [];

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
      }
    }

    // Fallback: destroy VM(s) directly via Proxmox API
    if (!tfDestroyed && provider.type === 'PROXMOX') {
      // Collect all VM IDs from service record and outputs
      const vmIds = new Set<number>();
      if (service.vmId) vmIds.add(service.vmId);

      const outputs = service.outputs as Record<string, unknown> | null;
      if (outputs) {
        for (const [key, val] of Object.entries(outputs)) {
          if (key.includes('vm_id') && val != null) {
            const raw = typeof val === 'object' ? (val as any).value : val;
            const num = Number(raw);
            if (!isNaN(num) && num > 0) vmIds.add(num);
          }
        }
      }

      if (vmIds.size > 0) {
        await logger.info(`Falling back to Proxmox API to destroy ${vmIds.size} VM(s): ${[...vmIds].join(', ')}...`);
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
        // Ignore cleanup errors
      }
    }

    // Clean up OpenBao AppRoles for VMs
    try {
      const bao = await getOpenBaoClient();
      if (bao) {
        for (const role of ['db', 'web', 'proxy', 'app']) {
          await bao.deleteVmAppRole(service.id, role);
        }
        await logger.info('VM AppRoles removed from OpenBao');
      }
    } catch (err: any) {
      await logger.warn(`Failed to clean up AppRoles: ${err.message}`);
    }

    // Clean up OpenBao Database Engine registrations
    try {
      const dbService = await getOpenBaoDatabaseService();
      if (dbService) {
        await dbService.unregisterService(service.id);
        await logger.info('Database Engine registrations removed from OpenBao');
      }
    } catch (err: any) {
      await logger.warn(`Failed to clean up Database Engine: ${err.message}`);
    }

    // Clean up OpenBao KV secrets
    if (service.secretsBackend === 'openbao') {
      try {
        const bao = await getOpenBaoClient();
        if (bao) {
          await bao.deleteServiceSecrets(service.catalogSlug, service.id);
          await logger.info('KV secrets removed from OpenBao');
        }
      } catch (err: any) {
        await logger.warn(`Failed to clean up OpenBao secrets: ${err.message}`);
      }
    }

    // If destroying Keycloak, revert auth to bootstrap mode
    if (service.catalogSlug === 'keycloak') {
      try {
        const { getConfigService } = await import('./config.js');
        const configService = getConfigService();
        const authConfig = await configService.getConfig('auth.keycloak');
        if (authConfig) {
          await configService.setConfig('auth.keycloak', { ...authConfig as any, enabled: false });
          const { invalidateAuthModeCache } = await import('../middleware/auth.js');
          invalidateAuthModeCache();
          await logger.info('Keycloak auth disabled — reverted to bootstrap mode');
        }
      } catch (err: any) {
        await logger.warn(`Failed to disable Keycloak auth: ${err.message}`);
      }
    }

    // Clean up Cloudflare DNS + tunnel ingress
    try {
      const configService = getConfigService();
      const cfConfig = await configService.getConfig<Record<string, any>>('cloudflare.config');
      if (cfConfig?.zoneId && cfConfig?.accountId) {
        const cfToken = await configService.getConfig<string>('cloudflare.apiToken');
        if (cfToken) {
          const { CloudflareClient } = await import('./cloudflare.js');
          const cf = new CloudflareClient(cfToken);
          const orgDomain = await configService.getOrgDomain(service.orgId);

          if (orgDomain) {
            const serviceConfig = service.config as Record<string, any> | null;
            const hostname = serviceConfig?.hostname || `${service.catalogSlug}.${orgDomain}`;

            // Remove DNS CNAME
            try {
              const records = await cf.listDnsRecords(cfConfig.zoneId, 'CNAME');
              const record = records.find(r => r.name === hostname);
              if (record) {
                await cf.deleteDnsRecord(cfConfig.zoneId, record.id);
                await logger.info(`CF DNS removed: ${hostname}`);
              }
            } catch { /* best effort */ }

            // Remove tunnel ingress rule
            if (cfConfig.tunnelId) {
              try {
                const removed = await cf.removeIngressRule(cfConfig.accountId, cfConfig.tunnelId, hostname);
                if (removed) await logger.info(`CF tunnel ingress removed: ${hostname}`);
              } catch { /* best effort */ }
            }

            // Extra subdomains for multi-subdomain services
            const extraHosts: string[] = [];
            if (service.catalogSlug === 'prometheus') extraHosts.push(`grafana.${orgDomain}`);
            if (service.catalogSlug === 'keycloak') extraHosts.push(`auth.${orgDomain}`);
            if (service.catalogSlug === 'apex') {
              extraHosts.push(`apex-admin.${orgDomain}`, `apex-ws.${orgDomain}`);
            }
            for (const host of extraHosts) {
              try {
                const records = await cf.listDnsRecords(cfConfig.zoneId, 'CNAME');
                const record = records.find(r => r.name === host);
                if (record) await cf.deleteDnsRecord(cfConfig.zoneId, record.id);
                if (cfConfig.tunnelId) await cf.removeIngressRule(cfConfig.accountId, cfConfig.tunnelId, host);
              } catch { /* best effort */ }
            }
          }
        }
      }
    } catch (err: any) {
      await logger.warn(`CF cleanup failed (non-critical): ${err.message}`);
    }

    // Clean up service record
    await prisma.service.delete({ where: { id: service.id } });

    await logger.info('Service destroyed');
    await logger.progress(100);
  }

  /**
   * Destroy a VM directly via Proxmox API (fallback when terraform state is unavailable).
   */
  private async destroyViaProxmox(provider: Provider, vmId: number, logger: JobLogger): Promise<void> {
    const creds = provider.credentials as Record<string, unknown>;
    const endpoint = String(creds.endpoint || '').replace(/\/$/, '');
    const node = String(creds.defaultNode || 'pve');

    let token: string;
    if (creds.tokenId && creds.tokenSecret) {
      token = `${creds.tokenId}=${creds.tokenSecret}`;
    } else if (creds.apiToken) {
      token = String(creds.apiToken);
    } else {
      await logger.error('No Proxmox API credentials available for fallback destroy');
      throw new Error('Missing Proxmox API credentials');
    }

    const headers = {
      'Authorization': `PVEAPIToken=${token}`,
    };

    // Stop VM first (ignore errors if already stopped)
    try {
      await fetch(`${endpoint}/api2/json/nodes/${node}/qemu/${vmId}/status/stop`, {
        method: 'POST',
        headers,
      });
      // Wait for VM to stop
      await new Promise(resolve => setTimeout(resolve, 5000));
    } catch {
      // VM may already be stopped
    }

    // Destroy VM with purge
    const res = await fetch(`${endpoint}/api2/json/nodes/${node}/qemu/${vmId}?purge=1&destroy-unreferenced-disks=1`, {
      method: 'DELETE',
      headers,
    });

    if (!res.ok) {
      const body = await res.text();
      await logger.error(`Proxmox API destroy failed (${res.status}): ${body}`);
      throw new Error(`Proxmox API destroy failed: ${res.status}`);
    }

    await logger.info(`VM ${vmId} destroyed via Proxmox API`);
  }

  /**
   * Run postDeploy SSH commands to collect credentials from the VM.
   * Uses the ephemeral SSH key before it's destroyed.
   */
  private async runPostDeploy(
    steps: Array<{ type: string; command: string; saveAs: string }>,
    ipAddress: string,
    ephemeralKey: EphemeralKeyPair,
    provider: Provider,
    logger: JobLogger,
  ): Promise<Record<string, unknown>> {
    const creds = provider.credentials as Record<string, unknown>;
    const credentials: Record<string, unknown> = {};

    const jumpHost = creds.sshJumpHost ? String(creds.sshJumpHost) : undefined;
    const providerKey = await resolveProviderKeyPath(path.dirname(ephemeralKey.privateKeyPath));
    const sshArgs = buildSshArgs(ephemeralKey.privateKeyPath, jumpHost, providerKey);

    // Strip CIDR suffix from IP
    const ip = ipAddress.includes('/') ? ipAddress.split('/')[0] : ipAddress;

    for (const step of steps) {
      if (step.type !== 'ssh') continue;

      try {
        const { stdout } = await execFileAsync('ssh', [
          ...sshArgs,
          `deploy@${ip}`,
          step.command,
        ], { timeout: 30000 });

        // Try to parse as JSON, fall back to raw string
        try {
          credentials[step.saveAs] = JSON.parse(stdout.trim());
        } catch {
          credentials[step.saveAs] = stdout.trim();
        }

        await logger.info(`Collected: ${step.saveAs}`);
      } catch (err: any) {
        await logger.warn(`PostDeploy step '${step.saveAs}' failed: ${err.message}`);
      }
    }

    return credentials;
  }

  /**
   * Write a provider.tf file to the workspace for Proxmox SSH access.
   * The bpg/proxmox provider needs SSH to upload cloud-init files to the node.
   * Env vars for SSH are unreliable, so we use an explicit provider block.
   */
  private async writeProviderConfig(workspacePath: string, provider: Provider): Promise<void> {
    if (provider.type !== 'PROXMOX') return;

    const creds = provider.credentials as Record<string, unknown>;

    // Write SSH private key to file if provided in credentials (fallback for non-containerized)
    if (creds.sshPrivateKey) {
      const mountedKeyExists = await fs.access('/run/secrets/ssh_key').then(() => true).catch(() => false);
      if (!mountedKeyExists) {
        const keyPath = path.join(workspacePath, '.proxmox-ssh-key');
        const keyContent = String(creds.sshPrivateKey).trimEnd() + '\n';
        await fs.writeFile(keyPath, keyContent, { mode: 0o600 });
      }
    }

    const nodeName = String(creds.node || 'pve');
    const endpoint = String(creds.endpoint || '');
    const sshHost = endpoint.replace(/^https?:\/\//, '').replace(/:\d+$/, '');

    const providerTf = [
      'terraform {',
      '  required_providers {',
      '    proxmox = {',
      '      source  = "bpg/proxmox"',
      '      version = ">= 0.70.0"',
      '    }',
      '  }',
      '}',
      '',
      'provider "proxmox" {',
      '  ssh {',
      '    username    = "root"',
      '    private_key = file("/run/secrets/ssh_key")',
      '    agent       = false',
      '    node {',
      `      name    = "${nodeName}"`,
      `      address = "${sshHost}"`,
      '    }',
      '  }',
      '}',
      '',
    ].join('\n');

    await fs.writeFile(path.join(workspacePath, 'provider.tf'), providerTf);
  }

  /**
   * Build provider-specific environment variables for Terraform.
   */
  private buildTfEnv(provider: Provider): Record<string, string> {
    const creds = provider.credentials as Record<string, unknown>;
    const env: Record<string, string> = {};

    switch (provider.type) {
      case 'PROXMOX': {
        // bpg/proxmox provider uses PROXMOX_VE_* env vars
        if (creds.endpoint) env.PROXMOX_VE_ENDPOINT = String(creds.endpoint);

        // Handle both tokenId+tokenSecret and combined apiToken
        if (creds.tokenId && creds.tokenSecret) {
          env.PROXMOX_VE_API_TOKEN = `${creds.tokenId}=${creds.tokenSecret}`;
        } else if (creds.apiToken) {
          env.PROXMOX_VE_API_TOKEN = String(creds.apiToken);
        }

        // SSH for Proxmox provider (needed for snippet upload, cloud image download)
        if (creds.sshUsername) env.PROXMOX_VE_SSH_USERNAME = String(creds.sshUsername);
        if (creds.sshPrivateKey) env.PROXMOX_VE_SSH_PRIVATE_KEY = String(creds.sshPrivateKey);
        env.PROXMOX_VE_SSH_AGENT = 'false';

        // TLS verification: skip only if explicitly opted in (self-signed certs)
        if (creds.insecureTls) env.PROXMOX_VE_INSECURE = '1';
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
    ephemeralKeys: Map<string, EphemeralKeyPair>,
    orgSettings: Record<string, any> = {},
  ): Record<string, unknown> {
    const vars: Record<string, unknown> = {};
    const creds = provider.credentials as Record<string, unknown>;

    // Auto-generate passwords for variables with generate: true that weren't provided
    // Respect showWhen conditions — don't generate if the condition isn't met
    const effectiveConfig = { ...config };
    for (const variable of definition.variables ?? []) {
      if (variable.generate && !effectiveConfig[variable.name]) {
        // Check showWhen condition
        if (variable.showWhen) {
          const conditionValue = effectiveConfig[variable.showWhen.field];
          if (conditionValue !== variable.showWhen.value) {
            continue; // Skip generation — the field isn't visible/relevant
          }
        }
        const len = variable.generateLength || 24;
        effectiveConfig[variable.name] = randomBytes(Math.ceil(len * 3 / 4))
          .toString('base64url')
          .substring(0, len);
      }
    }

    // Map user config to terraform variables using the definition's variable mapping.
    // YAML format: { configKey: terraformVarName }
    if (definition.terraform?.variableMapping) {
      for (const [configKey, tfVar] of Object.entries(definition.terraform.variableMapping)) {
        if (effectiveConfig[configKey] !== undefined) {
          vars[tfVar as string] = effectiveConfig[configKey];
        }
      }
    }

    // Also pass any config values that match terraform variable names directly
    // (skip keys that are already handled by variableMapping or processed separately)
    const mappedKeys = new Set(Object.keys(definition.terraform?.variableMapping ?? {}));
    const internalKeys = new Set(['vm_id', 'ip_address', 'gateway', 'subnet']);
    for (const variable of definition.variables ?? []) {
      const tfName = variable.name;
      if (effectiveConfig[tfName] !== undefined && !(tfName in vars) && !mappedKeys.has(tfName) && !internalKeys.has(tfName)) {
        vars[tfName] = effectiveConfig[tfName];
      }
    }

    // Resolve gateway: explicit config > org default > infer from IP
    const defaultSubnet = orgSettings.subnetMask || '/24';
    const resolveGateway = (ip?: unknown) => {
      if (config.gateway) return String(config.gateway);
      if (orgSettings.defaultGateway) return orgSettings.defaultGateway;
      if (ip) return this.inferGateway(String(ip));
      return '';
    };

    // Inject standard infrastructure variables from config (VM ID, IP, gateway)
    // Only inject these if the service doesn't define its own IP/VM variables
    const hasOwnIpVars = (definition.variables ?? []).some(v => v.name.includes('ip_address'));
    if (!hasOwnIpVars) {
      if (config.vm_id !== undefined) vars['vm_id'] = Number(config.vm_id);
      if (config.ip_address) {
        let ip = String(config.ip_address);
        if (!ip.includes('/')) {
          const subnet = String(config.subnet || defaultSubnet);
          ip += subnet.startsWith('/') ? subnet : `/${subnet}`;
        }
        vars['ip_address'] = ip;
      }
      const gw = resolveGateway(config.ip_address);
      if (gw) vars['gateway'] = gw;
    }

    // Inject domain from org settings if the service expects it
    if (orgSettings.domain && !vars['domain']) {
      vars['domain'] = orgSettings.domain;
    }

    // Single-VM mode: copy standard infra fields to per-VM variables
    // When deployment_mode=single, the user provides a single IP/VM ID via standard fields,
    // and we set both db_ and web_ IP to the same value for the terraform module
    if (effectiveConfig.deployment_mode === 'single') {
      vars['deployment_mode'] = 'single';
      if (config.ip_address) {
        let ip = String(config.ip_address);
        if (!ip.includes('/')) ip += defaultSubnet;
        vars['db_ip_address'] = ip;
        vars['web_ip_address'] = ip;
      }
      if (config.vm_id !== undefined) {
        vars['db_vm_id'] = Number(config.vm_id);
      }
      const gw = resolveGateway(config.ip_address);
      if (gw) vars['gateway'] = gw;
    }

    // Auto-append subnet to any IP address variables that are missing CIDR notation
    for (const key of Object.keys(vars)) {
      if (key.includes('ip_address') && typeof vars[key] === 'string') {
        const ip = vars[key] as string;
        if (ip && !ip.includes('/')) {
          vars[key] = ip + defaultSubnet;
        }
      }
    }

    // Inject ephemeral SSH key pair(s) — per-VM for multi-VM services
    // Provider-level shared key goes to ALL VMs
    const providerSshKeys: string[] = [];
    if (creds.sshPublicKey) providerSshKeys.push(String(creds.sshPublicKey));

    // Global SSH key from setup (optional, user chose to add it)
    if (config._globalSshKey) providerSshKeys.push(String(config._globalSshKey));

    if (ephemeralKeys.has('')) {
      // Single-VM service: standard variables
      const key = ephemeralKeys.get('')!;
      const extraKeys = config.ssh_public_key ? [String(config.ssh_public_key)] : [];
      vars['ssh_public_keys'] = [key.publicKey, ...providerSshKeys, ...extraKeys];
      vars['ssh_private_key_path'] = key.privateKeyPath;
    } else {
      // Multi-VM service: per-VM prefixed variables
      // Each VM can have its own user-provided SSH key ({prefix}_ssh_public_key)
      // plus the shared provider key and the global ssh_public_key (if set)
      const globalUserKey = config.ssh_public_key ? [String(config.ssh_public_key)] : [];
      for (const [prefix, key] of ephemeralKeys) {
        const perVmKey = config[`${prefix}_ssh_public_key`] ? [String(config[`${prefix}_ssh_public_key`])] : [];
        vars[`${prefix}_ssh_public_keys`] = [key.publicKey, ...providerSshKeys, ...perVmKey, ...globalUserKey];
        vars[`${prefix}_ssh_private_key_path`] = key.privateKeyPath;
      }
    }

    // Inject provider-specific infrastructure variables
    switch (provider.type) {
      case 'PROXMOX': {
        if (creds.defaultNode) vars['proxmox_node'] = creds.defaultNode;
        if (config.storage_pool) vars['storage_pool'] = String(config.storage_pool);

        // SSH jump host for accessing VMs on private networks
        // Format: "user@host" or just "host" — split for the module's separate variables
        if (creds.sshJumpHost) {
          const jumpHost = String(creds.sshJumpHost);
          const atIdx = jumpHost.indexOf('@');
          if (atIdx !== -1) {
            vars['ssh_bastion_user'] = jumpHost.substring(0, atIdx);
            vars['ssh_jump_host'] = jumpHost.substring(atIdx + 1);
          } else {
            vars['ssh_jump_host'] = jumpHost;
          }
        }
        break;
      }
    }

    return vars;
  }

  /**
   * Detect VM prefixes from service definition variables.
   * Variables named "{prefix}_ip_address" indicate multi-VM services.
   * Returns prefixes (e.g., ['db', 'web']) or empty array for single-VM.
   * When deployment_mode=single, returns empty (single-VM ephemeral key).
   */
  private getVmPrefixes(definition: ServiceDefinition, config?: Record<string, unknown>): string[] {
    // Single-VM deployment mode overrides multi-VM detection
    if (config?.deployment_mode === 'single') return [];

    const prefixes: string[] = [];
    for (const v of definition.variables ?? []) {
      const match = v.name.match(/^(.+)_ip_address$/);
      if (match) {
        prefixes.push(match[1]);
      }
    }
    // Only treat as multi-VM if there are 2+ IP address variables
    return prefixes.length >= 2 ? prefixes : [];
  }

  /**
   * Infer gateway from IP address (first usable IP in subnet, typically .1).
   * e.g. "192.168.100.50/24" → "192.168.100.1", "10.0.1.25" → "10.0.1.1"
   */
  private inferGateway(ip: string): string {
    const bare = ip.split('/')[0];
    const parts = bare.split('.');
    if (parts.length === 4) {
      parts[3] = '1';
      return parts.join('.');
    }
    return '';
  }

  /** Default port for known service types. */
  private getServicePort(slug: string): number {
    const ports: Record<string, number> = {
      openbao: 8200,
      keycloak: 8080,
      prometheus: 9090,
      grafana: 3000,
      apex: 8080,
    };
    return ports[slug] || 80;
  }

  /**
   * Register the deployed database with OpenBao Database Secret Engine.
   * Enables dynamic credential generation and root password rotation.
   * Only applies to services that have an oracle_sys_password variable.
   */
  private async registerWithDatabaseEngine(
    service: Service,
    definition: ServiceDefinition,
    tfvars: Record<string, unknown>,
    outputs: Record<string, unknown>,
    logger: JobLogger,
  ): Promise<void> {
    // Check if this service has a database password (Oracle or PostgreSQL)
    const hasOracleDb = (definition.variables ?? []).some(v => v.name === 'oracle_sys_password');
    if (!hasOracleDb) return;

    const dbService = await getOpenBaoDatabaseService();
    if (!dbService) {
      await logger.info('OpenBao Database Engine not available — skipping DB registration');
      return;
    }

    try {
      // Extract DB VM IP from outputs
      const dbIpOutput = outputs['db_vm_ip'] ?? outputs['vm_ip'];
      const dbIp = dbIpOutput
        ? typeof dbIpOutput === 'object' ? (dbIpOutput as any).value : String(dbIpOutput)
        : null;

      if (!dbIp) {
        await logger.warn('No DB IP in terraform outputs — skipping Database Engine registration');
        return;
      }

      // Strip CIDR suffix
      const host = dbIp.includes('/') ? dbIp.split('/')[0] : dbIp;

      const sysPassword = String(tfvars['oracle_sys_password'] || '');
      if (!sysPassword) {
        await logger.warn('No SYS password available — skipping Database Engine registration');
        return;
      }

      // Determine PDB service name based on Oracle version
      const oracleVersion = String(tfvars['oracle_version'] || '26ai');
      const serviceName = oracleVersion === '19c' ? 'XEPDB1' : 'FREEPDB1';

      await logger.info(`Registering Oracle DB (${host}:1521/${serviceName}) with OpenBao Database Engine...`);

      await dbService.registerOracleDb({
        serviceId: service.id,
        host,
        port: 1521,
        serviceName,
        sysPassword,
      });

      await logger.info('Oracle DB registered with Database Engine — dynamic credentials available');

      // Rotate root credentials so the original SYS password is no longer valid
      // Only OpenBao knows the new password from this point on
      try {
        await dbService.rotateRootCredentials(`svc-${service.id}-oracle`);
        await logger.info('SYS root password rotated — original password invalidated');
      } catch (err: any) {
        await logger.warn(`Root rotation failed (non-critical): ${err.message}`);
      }
    } catch (err: any) {
      await logger.warn(`Database Engine registration failed (non-critical): ${err.message}`);
    }
  }

  /**
   * Install OpenBao Agent on deployed VMs for automatic secret templating.
   * Creates per-VM AppRoles and runs install/configure scripts via SSH.
   */
  private async installOpenBaoAgent(
    service: Service,
    _definition: ServiceDefinition,
    outputs: Record<string, unknown>,
    ephemeralKeys: Map<string, EphemeralKeyPair>,
    provider: Provider,
    logger: JobLogger,
  ): Promise<void> {
    const bao = await getOpenBaoClient();
    if (!bao) return;

    const health = await bao.healthCheck();
    if (!health.healthy) return;
    const baoVersion = health.version || '2.5.1';

    // Determine OpenBao API address for the agent to connect to
    const openbaoService = await prisma.service.findFirst({
      where: { catalogSlug: 'openbao', status: 'RUNNING' },
      select: { outputs: true, ipAddress: true },
    });
    if (!openbaoService) {
      await logger.info('No running OpenBao service found — skipping Agent install');
      return;
    }

    const baoOutputs = openbaoService.outputs as Record<string, any> | null;
    const openbaoAddr = baoOutputs?.api_addr?.value ?? baoOutputs?.api_addr
      ?? (openbaoService.ipAddress ? `https://${openbaoService.ipAddress}:8200` : null);
    if (!openbaoAddr) return;

    const creds = provider.credentials as Record<string, unknown>;

    // Determine which VMs to install the agent on
    const vmEntries: Array<{ role: string; ip: string; keyPath: string }> = [];

    // Multi-VM: look for db_vm_ip, web_vm_ip in outputs
    for (const [prefix, key] of ephemeralKeys) {
      if (!prefix) continue; // single-VM handled below
      const ipKey = `${prefix}_vm_ip`;
      const ipOutput = outputs[ipKey];
      if (ipOutput) {
        const ip = typeof ipOutput === 'object' ? (ipOutput as any).value : String(ipOutput);
        const stripped = ip.includes('/') ? ip.split('/')[0] : ip;
        vmEntries.push({ role: prefix, ip: stripped, keyPath: key.privateKeyPath });
      }
    }

    // Single-VM fallback
    if (vmEntries.length === 0 && ephemeralKeys.has('')) {
      const ipOutput = outputs['vm_ip'] ?? outputs['ip_address'];
      if (ipOutput) {
        const ip = typeof ipOutput === 'object' ? (ipOutput as any).value : String(ipOutput);
        const stripped = ip.includes('/') ? ip.split('/')[0] : ip;
        vmEntries.push({ role: 'app', ip: stripped, keyPath: ephemeralKeys.get('')!.privateKeyPath });
      }
    }

    for (const vm of vmEntries) {
      try {
        await logger.info(`Installing OpenBao Agent on ${vm.role} VM (${vm.ip})...`);

        // Create scoped AppRole for this VM
        const appRole = await bao.createVmAppRole({
          serviceId: service.id,
          vmRole: vm.role as 'db' | 'web' | 'proxy' | 'app',
        });

        const dbJumpHost = creds.sshJumpHost ? String(creds.sshJumpHost) : undefined;
        const dbProviderKey = await resolveProviderKeyPath(path.dirname(vm.keyPath));
        const sshBase = buildSshArgs(vm.keyPath, dbJumpHost, dbProviderKey);

        const target = `deploy@${vm.ip}`;

        // Install agent binary
        await execFileAsync('ssh', [...sshBase, target,
          `curl -fSL https://github.com/openbao/openbao/releases/download/v${baoVersion}/bao_${baoVersion}_Linux_x86_64.tar.gz | sudo tar xz -C /usr/local/bin bao && sudo chmod 755 /usr/local/bin/bao`,
        ], { timeout: 120000 });

        // Create agent user and directories
        await execFileAsync('ssh', [...sshBase, target,
          'sudo id openbao-agent &>/dev/null || sudo useradd --system --home-dir /etc/openbao-agent --shell /usr/sbin/nologin openbao-agent && ' +
          'sudo mkdir -p /etc/openbao-agent /var/lib/openbao-agent/rendered && ' +
          'sudo chown openbao-agent:openbao-agent /etc/openbao-agent /var/lib/openbao-agent /var/lib/openbao-agent/rendered && ' +
          'sudo chmod 750 /etc/openbao-agent /var/lib/openbao-agent',
        ], { timeout: 30000 });

        // Write AppRole credentials via heredoc (roleId/secretId are UUIDs from OpenBao, safe for heredoc)
        await execFileAsync('ssh', [...sshBase, target,
          `sudo tee /etc/openbao-agent/role-id > /dev/null <<'ROLE'\n${appRole.roleId}\nROLE\n` +
          `sudo tee /etc/openbao-agent/secret-id > /dev/null <<'SECRET'\n${appRole.secretId}\nSECRET\n` +
          'sudo chmod 600 /etc/openbao-agent/role-id /etc/openbao-agent/secret-id && ' +
          'sudo chown openbao-agent:openbao-agent /etc/openbao-agent/role-id /etc/openbao-agent/secret-id',
        ], { timeout: 15000 });

        // Write agent.hcl config
        const agentHcl = `pid_file = "/var/run/openbao-agent.pid"
vault {
  address = "${openbaoAddr}"
  tls_skip_verify = true
}
auto_auth {
  method "approle" {
    config = {
      role_id_file_path   = "/etc/openbao-agent/role-id"
      secret_id_file_path = "/etc/openbao-agent/secret-id"
      remove_secret_id_file_after_reading = false
    }
  }
  sink "file" {
    config = {
      path = "/etc/openbao-agent/token"
      mode = 0600
    }
  }
}`;

        await execFileAsync('ssh', [...sshBase, target,
          `sudo tee /etc/openbao-agent/agent.hcl > /dev/null <<'EOHCL'\n${agentHcl}\nEOHCL\n` +
          'sudo chmod 640 /etc/openbao-agent/agent.hcl && ' +
          'sudo chown openbao-agent:openbao-agent /etc/openbao-agent/agent.hcl',
        ], { timeout: 15000 });

        // Write systemd service
        const serviceUnit = `[Unit]
Description=OpenBao Agent
After=network-online.target
Wants=network-online.target
[Service]
User=openbao-agent
Group=openbao-agent
ExecStart=/usr/local/bin/bao agent -config=/etc/openbao-agent/agent.hcl
ExecReload=/bin/kill -HUP $MAINPID
KillSignal=SIGTERM
Restart=on-failure
RestartSec=5
LimitNOFILE=65536
ProtectSystem=full
ProtectHome=true
NoNewPrivileges=true
PrivateDevices=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target`;

        await execFileAsync('ssh', [...sshBase, target,
          `sudo tee /etc/systemd/system/openbao-agent.service > /dev/null <<'EOUNIT'\n${serviceUnit}\nEOUNIT\n` +
          'sudo systemctl daemon-reload && sudo systemctl enable --now openbao-agent',
        ], { timeout: 30000 });

        await logger.info(`OpenBao Agent installed on ${vm.role} VM (${vm.ip})`);
      } catch (err: any) {
        await logger.warn(`OpenBao Agent install failed on ${vm.role} VM (non-critical): ${err.message}`);
      }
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
