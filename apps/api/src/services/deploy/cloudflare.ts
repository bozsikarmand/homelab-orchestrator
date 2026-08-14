/**
 * Cloudflare auto-configuration for deploy engine.
 * Handles DNS CNAME creation, tunnel ingress rules, and cloudflared installation.
 */

import type { Service } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import { getConfigService } from '../config.js';
import { CloudflareClient, type CloudflareConfig } from '../cloudflare.js';
import { JobLogger } from '../../jobs/log.js';
import { sshExec } from './ssh.js';
import { getServicePort } from './utils.js';

/**
 * Auto-configure Cloudflare after deploying a non-Traefik service:
 * 1. DNS CNAME → tunnel
 * 2. Tunnel ingress rule (if no wildcard)
 */
export async function configureServiceDns(
  service: Service,
  definition: ServiceDefinition,
  ipAddress: string,
  logger: JobLogger,
  portOverride?: number
): Promise<void> {
  const configService = getConfigService();
  const cfConfig = await configService.getConfig<CloudflareConfig>('cloudflare.config');

  if (!cfConfig?.zoneId || !cfConfig?.tunnelId || !cfConfig?.accountId) return;

  const cfToken = await configService.getConfig<string>('cloudflare.apiToken');
  if (!cfToken) return;

  const cf = new CloudflareClient(cfToken);
  const orgDomain = await configService.getOrgDomain(service.orgId);
  if (!orgDomain) return;

  const serviceConfig = service.config as Record<string, unknown> | null;
  const hostname = (serviceConfig?.hostname as string) || `${definition.slug}.${orgDomain}`;
  const backendPort = portOverride ?? getServicePort(definition.slug);
  const backendUrl = `http://${ipAddress}:${backendPort}`;

  // 1. DNS CNAME → tunnel
  try {
    await cf.createCnameDnsRecord(cfConfig.zoneId, hostname, cfConfig.tunnelId);
    await logger.info(`CF DNS: ${hostname} → tunnel`);
  } catch (err: any) {
    if (!err.message?.includes('already exists')) throw err;
    await logger.info(`CF DNS: ${hostname} already exists`);
  }

  // 2. Tunnel ingress rule (skip if wildcard exists)
  const tunnelCfg = await cf.getTunnelConfig(cfConfig.accountId, cfConfig.tunnelId);
  const hasWildcard = tunnelCfg.ingress?.some((r) => r.hostname === `*.${orgDomain}`);
  if (!hasWildcard) {
    const added = await cf.addIngressRule(
      cfConfig.accountId,
      cfConfig.tunnelId,
      hostname,
      backendUrl
    );
    if (added) await logger.info(`CF tunnel ingress: ${hostname} → ${backendUrl}`);
  }

  // Extra entries for multi-subdomain services
  const extras: Array<{ host: string; port: number }> = [];
  if (definition.slug === 'prometheus') extras.push({ host: `grafana.${orgDomain}`, port: 3000 });
  if (definition.slug === 'keycloak') extras.push({ host: `auth.${orgDomain}`, port: 8080 });
  // Mirrors cleanupServiceDns(): the Traefik config emits apex-admin/apex-ws
  // routers, so their CNAMEs + tunnel ingress must exist too.
  if (definition.slug === 'apex') {
    extras.push(
      { host: `apex-admin.${orgDomain}`, port: backendPort },
      { host: `apex-ws.${orgDomain}`, port: backendPort }
    );
  }

  for (const { host, port } of extras) {
    try {
      await cf.createCnameDnsRecord(cfConfig.zoneId, host, cfConfig.tunnelId);
    } catch {
      /* may exist */
    }
    if (!hasWildcard) {
      await cf.addIngressRule(
        cfConfig.accountId,
        cfConfig.tunnelId,
        host,
        `http://${ipAddress}:${port}`
      );
    }
  }
}

/**
 * Install cloudflared on a Traefik VM and configure tunnel.
 */
export async function installCloudflared(
  sshArgs: string[],
  ipAddress: string,
  logger: JobLogger
): Promise<void> {
  const configService = getConfigService();
  const cfConfig = await configService.getConfig<CloudflareConfig>('cloudflare.config');

  await logger.info(
    `CF config check: tunnelId=${!!cfConfig?.tunnelId}, accountId=${!!cfConfig?.accountId}`
  );
  if (!cfConfig?.tunnelId || !cfConfig?.accountId) return;

  const cfToken = await configService.getConfig<string>('cloudflare.apiToken');
  await logger.info(`CF API token: ${cfToken ? 'found' : 'missing'}`);
  if (!cfToken) return;

  const cf = new CloudflareClient(cfToken);
  const tunnelToken = await cf.getTunnelToken(cfConfig.accountId, cfConfig.tunnelId);

  // Install cloudflared binary
  const installResult = await sshExec(
    sshArgs,
    `deploy@${ipAddress}`,
    'if ! command -v cloudflared &>/dev/null; then ' +
      'curl -fSL -o /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && ' +
      'sudo install -m 755 /tmp/cloudflared /usr/local/bin/cloudflared && rm -f /tmp/cloudflared && ' +
      'echo "cloudflared installed"; else echo "cloudflared already installed"; fi',
    { timeout: 120000 }
  );
  await logger.info(installResult.stdout.trim() || 'cloudflared install step done');

  // Verify binary exists
  await sshExec(sshArgs, `deploy@${ipAddress}`, '/usr/local/bin/cloudflared --version', {
    timeout: 10000,
  });

  // Install as systemd service
  await sshExec(
    sshArgs,
    `deploy@${ipAddress}`,
    `sudo /usr/local/bin/cloudflared service install ${tunnelToken}`,
    { timeout: 30000 }
  );

  // Ensure the service is running
  await sshExec(
    sshArgs,
    `deploy@${ipAddress}`,
    'sudo systemctl enable --now cloudflared 2>/dev/null || sudo systemctl restart cloudflared',
    { timeout: 15000 }
  );

  await logger.info(`Cloudflared configured: tunnel ${cfConfig.tunnelName || cfConfig.tunnelId}`);
}

/**
 * Clean up Cloudflare DNS + tunnel ingress on service destroy.
 */
export async function cleanupServiceDns(service: Service, logger: JobLogger): Promise<void> {
  const configService = getConfigService();
  const cfConfig = await configService.getConfig<CloudflareConfig>('cloudflare.config');
  if (!cfConfig?.zoneId || !cfConfig?.accountId) {
    await logger.warn('CF cleanup skipped: cloudflare.config missing zoneId or accountId');
    return;
  }

  const cfToken = await configService.getConfig<string>('cloudflare.apiToken');
  if (!cfToken) {
    await logger.warn('CF cleanup skipped: cloudflare.apiToken not set');
    return;
  }

  const cf = new CloudflareClient(cfToken);
  const orgDomain = await configService.getOrgDomain(service.orgId);
  if (!orgDomain) {
    await logger.warn('CF cleanup skipped: org domain not set');
    return;
  }

  const serviceConfig = service.config as Record<string, unknown> | null;
  const primaryHostname =
    (serviceConfig?.hostname as string) || `${service.catalogSlug}.${orgDomain}`;

  // Gather all hostnames to clean up
  const hostnames: string[] = [primaryHostname];
  if (service.catalogSlug === 'prometheus') hostnames.push(`grafana.${orgDomain}`);
  if (service.catalogSlug === 'keycloak') hostnames.push(`auth.${orgDomain}`);
  if (service.catalogSlug === 'apex') {
    hostnames.push(`apex-admin.${orgDomain}`, `apex-ws.${orgDomain}`);
  }

  // Fetch all CNAME records once
  let records: Array<{ id: string; name: string }> = [];
  try {
    records = await cf.listDnsRecords(cfConfig.zoneId, 'CNAME');
  } catch (err: any) {
    await logger.warn(`CF listDnsRecords failed: ${err.message}`);
  }

  for (const host of hostnames) {
    const record = records.find((r) => r.name === host);
    if (record) {
      try {
        await cf.deleteDnsRecord(cfConfig.zoneId, record.id);
        await logger.info(`CF DNS removed: ${host}`);
      } catch (err: any) {
        await logger.warn(`CF DNS delete failed for ${host}: ${err.message}`);
      }
    } else {
      await logger.debug(`CF DNS not found (already deleted?): ${host}`);
    }

    if (cfConfig.tunnelId) {
      try {
        const removed = await cf.removeIngressRule(cfConfig.accountId, cfConfig.tunnelId, host);
        if (removed) await logger.info(`CF tunnel ingress removed: ${host}`);
      } catch (err: any) {
        await logger.warn(`CF tunnel ingress removal failed for ${host}: ${err.message}`);
      }
    }
  }
}
