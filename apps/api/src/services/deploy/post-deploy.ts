/**
 * Post-deploy hooks for the deploy engine.
 *
 * Runs after the service record is updated: registers dynamic database
 * credentials, installs the secrets backend agent on VMs, auto-configures
 * platform services (OpenBao, Keycloak, Traefik), sets up Cloudflare DNS +
 * tunnel ingress, and defers game-server plugin/mod installation until
 * after the first boot.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import type { Service, Provider } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import type { EphemeralKeyPair } from '../ssh-keygen.js';
import { JobLogger } from '../../jobs/log.js';
import { getConfigService } from '../config.js';
import { registerDynamicDatabase, installSecretsAgent } from './secrets.js';
import { configureServiceDns, installCloudflared } from './cloudflare.js';
import { buildSshArgs, resolveProviderKeyPath, PROVIDER_KEY_PATH } from './ssh.js';
import type { DeployCredentials } from './credentials.js';

const execFileAsync = promisify(execFile);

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

export async function runPostDeployHooks(
  service: Service,
  definition: ServiceDefinition,
  provider: Provider,
  tfvars: Record<string, unknown>,
  outputs: Record<string, unknown>,
  ephemeralKeys: Map<string, EphemeralKeyPair>,
  workspacePath: string,
  ipAddress: string | null,
  serviceConfig: Record<string, unknown>,
  credentials: DeployCredentials,
  logger: JobLogger
): Promise<void> {
  const { collected, generated } = credentials;

  // Register with dynamic database credentials backend (Oracle DB services)
  await registerDynamicDatabase(service, definition, tfvars, outputs, logger);

  // Install secrets backend agent on VMs
  try {
    await installSecretsAgent(service, outputs, ephemeralKeys, provider, logger, definition);
  } catch (err: any) {
    await logger.warn(`Secrets backend agent installation failed (non-critical): ${err.message}`);
  }

  // Auto-configure OpenBao after deploy (save scoped token for orchestrator use)
  if (definition.slug === 'openbao' && ipAddress && collected.init_output) {
    try {
      const initOutput = JSON.parse(collected.init_output);
      if (initOutput.root_token) {
        const configService = getConfigService();
        const { OpenBaoClient } = await import('../openbao.js');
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

  // Auto-configure Keycloak after deploy
  if (definition.slug === 'keycloak' && ipAddress) {
    try {
      const keycloakOutputs = outputs as Record<string, unknown>;
      const adminUserOutput = keycloakOutputs.admin_user;
      const adminUser =
        (typeof adminUserOutput === 'object' && adminUserOutput !== null
          ? (adminUserOutput as Record<string, unknown>).value
          : adminUserOutput) ?? 'admin';
      const adminPassword = generated['admin_password'] || '';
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

  // Auto-configure Traefik to route back to orchestrator after Traefik deploy
  if (definition.slug === 'traefik' && ipAddress) {
    await configureTraefik(
      service,
      provider,
      tfvars,
      ephemeralKeys,
      workspacePath,
      ipAddress,
      logger
    );
  }

  // Auto-configure Cloudflare DNS + tunnel ingress for non-Traefik services
  // (skip when the service handles its own external access, e.g. game-server via playit)
  if (ipAddress && definition.slug !== 'traefik' && !definition.skipCloudflareDns) {
    try {
      await configureServiceDns(service, definition, ipAddress, logger);
    } catch (err: any) {
      await logger.warn(`CF auto-config failed (non-critical): ${err.message}`);
    }
  }

  // Game-server: deferred plugin/mod install.
  //
  // We don't pass SPIGET_RESOURCES / MODRINTH_PROJECTS to the itzg image
  // anymore because its strict version-compat check crashes the container
  // whenever a picked plugin hasn't declared compat with the latest MC
  // drop. Instead, the orchestrator waits for the server to boot once,
  // then runs its own permissive installer (strict → fall back to
  // newest release) over SSH.
  if (ipAddress && service.catalogSlug === 'game-server') {
    await installGameServerPlugins(service, provider, serviceConfig, ipAddress, logger);
  }
}

/**
 * Point Traefik's HTTP provider back at the orchestrator and add the
 * orchestrator route, then set up the cloudflared tunnel.
 */
async function configureTraefik(
  service: Service,
  provider: Provider,
  tfvars: Record<string, unknown>,
  ephemeralKeys: Map<string, EphemeralKeyPair>,
  workspacePath: string,
  ipAddress: string,
  logger: JobLogger
): Promise<void> {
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
        const orchUrlB64 = Buffer.from(`${orchestratorUrl}/api/traefik/config`).toString('base64');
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

/**
 * Wait for the game server to finish its first boot, then install the
 * picked Spiget/Modrinth plugins and accept Bluemap's client download.
 */
async function installGameServerPlugins(
  service: Service,
  provider: Provider,
  serviceConfig: Record<string, unknown>,
  ipAddress: string,
  logger: JobLogger
): Promise<void> {
  const spigetIds = String(serviceConfig.spiget_plugins ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const modrinthIds = String(serviceConfig.modrinth_projects ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const totalPicks = spigetIds.length + modrinthIds.length;

  if (totalPicks === 0) return;

  try {
    const {
      waitForServerReady,
      installPlugin,
      acceptBluemapDownloadIfPresent,
      parsePluginChecksums,
    } = await import('../game-plugins.js');
    const creds = provider.credentials as Record<string, unknown>;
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
          if (id.toLowerCase() === 'bluemap' || r.filename.toLowerCase().includes('bluemap')) {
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
