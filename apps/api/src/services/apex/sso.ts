/**
 * Keycloak SSO integration for APEX workspaces.
 *
 * Automates the Keycloak side: OIDC client creation (standard flow + PKCE)
 * and secret storage in OpenBao per-service secrets. The APEX side has no
 * supported PL/SQL API for creating OIDC authentication schemes (and direct
 * DML on wwv_flow_* is forbidden), so the runtime script emits precise
 * builder instructions instead — the returned state carries
 * `automated: false` in that case. See docs/apex-service-expansion-plan.md.
 */

import { serviceRepository } from '../../repositories/service.js';
import { getConfigService } from '../config.js';
import { getSecretsManager } from '../secrets-manager.js';
import { resolveApexTargets, runOnDb, uploadRuntimeScript } from './common.js';

interface KcAuthConfig {
  enabled?: boolean;
  issuerUrl?: string;
  clientId?: string;
  adminUrl?: string;
  adminUser?: string;
  adminPassword?: string;
  realm?: string;
}

export interface ApexSsoState {
  provider: 'keycloak';
  clientId: string;
  realm: string;
  workspace: string;
  discoveryUrl: string;
  automated: boolean;
  configuredAt: string;
}

async function getKcAdminToken(
  adminUrl: string,
  adminUser: string,
  adminPassword: string
): Promise<string> {
  const res = await fetch(`${adminUrl}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: adminUser,
      password: adminPassword,
    }),
  });
  if (!res.ok) throw new Error(`Keycloak admin token request failed: ${res.status}`);
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) throw new Error('Keycloak admin token response missing access_token');
  return data.access_token;
}

async function resolvePublicHost(service: { orgId: string; config: unknown }): Promise<string> {
  const config = (service.config as Record<string, unknown>) ?? {};
  if (typeof config.hostname === 'string' && config.hostname) return config.hostname;
  const configService = getConfigService();
  const orgDomain = await configService.getOrgDomain(service.orgId);
  if (!orgDomain) throw new Error('Organization domain not configured and no service hostname set');
  return `apex.${orgDomain}`;
}

/**
 * Create/update the Keycloak OIDC client for this APEX service, store the
 * client secret in OpenBao, and run the APEX-side configuration script.
 */
export async function configureKeycloakSso(
  serviceId: string,
  options: { workspace: string }
): Promise<ApexSsoState> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error(`Service not found: ${serviceId}`);

  const configService = getConfigService();
  const kc = await configService.getConfig<KcAuthConfig>('auth.keycloak');
  if (!kc?.adminUrl || !kc.adminUser || !kc.adminPassword || !kc.realm || !kc.issuerUrl) {
    throw new Error(
      'Keycloak admin credentials not available. They are only stored when Keycloak was deployed via the orchestrator.'
    );
  }

  const host = await resolvePublicHost(service);
  const clientId = `apex-${serviceId.slice(-8)}`;
  const discoveryUrl = `${kc.issuerUrl.replace(/\/$/, '')}/.well-known/openid-configuration`;

  // 1. KC admin token
  const token = await getKcAdminToken(kc.adminUrl, kc.adminUser, kc.adminPassword);
  const adminBase = `${kc.adminUrl}/admin/realms/${kc.realm}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  // 2. Upsert the OIDC client (standard flow + PKCE)
  const findRes = await fetch(`${adminBase}/clients?clientId=${encodeURIComponent(clientId)}`, {
    headers,
  });
  if (!findRes.ok) throw new Error(`Keycloak client lookup failed: ${findRes.status}`);
  const found = (await findRes.json()) as Array<{ id: string }>;

  const clientPayload = {
    clientId,
    name: `APEX ${service.name}`,
    enabled: true,
    protocol: 'openid-connect',
    publicClient: false,
    standardFlowEnabled: true,
    directAccessGrantsEnabled: false,
    serviceAccountsEnabled: false,
    redirectUris: [`https://${host}/ords/apex_authentication.callback`],
    webOrigins: [`https://${host}`],
    attributes: {
      'pkce.code.challenge.method': 'S256',
      'post.logout.redirect.uris': `https://${host}/ords/r/*`,
    },
  };

  let kcInternalId: string;
  if (found.length > 0) {
    kcInternalId = found[0].id;
    const updateRes = await fetch(`${adminBase}/clients/${kcInternalId}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(clientPayload),
    });
    if (!updateRes.ok) throw new Error(`Keycloak client update failed: ${updateRes.status}`);
  } else {
    const createRes = await fetch(`${adminBase}/clients`, {
      method: 'POST',
      headers,
      body: JSON.stringify(clientPayload),
    });
    if (!createRes.ok) throw new Error(`Keycloak client create failed: ${createRes.status}`);
    const refind = await fetch(`${adminBase}/clients?clientId=${encodeURIComponent(clientId)}`, {
      headers,
    });
    const refound = (await refind.json()) as Array<{ id: string }>;
    if (refound.length === 0) throw new Error('Keycloak client created but not found on re-query');
    kcInternalId = refound[0].id;
  }

  // 3. Fetch the client secret
  const secretRes = await fetch(`${adminBase}/clients/${kcInternalId}/client-secret`, { headers });
  if (!secretRes.ok) throw new Error(`Keycloak client-secret fetch failed: ${secretRes.status}`);
  const secretData = (await secretRes.json()) as { value?: string };
  const clientSecret = secretData.value;
  if (!clientSecret) throw new Error('Keycloak returned an empty client secret');

  // 4. Store in the secrets manager (merge — writeServiceSecrets replaces the whole doc)
  const secretsMgr = await getSecretsManager();
  if (!secretsMgr) throw new Error('Secrets manager not available');
  const existing = (await secretsMgr.readServiceSecrets('apex', serviceId)) ?? {};
  await secretsMgr.writeServiceSecrets('apex', serviceId, {
    ...existing,
    sso_client_id: clientId,
    sso_client_secret: clientSecret,
    sso_discovery_url: discoveryUrl,
  });

  // 5. APEX side: version check + builder instructions (no supported API)
  const targets = await resolveApexTargets(service);
  await uploadRuntimeScript(targets, 'configure-apex-sso.sh', '/tmp/configure-apex-sso.sh');
  // Single-quote-escape every interpolated value: a secret/config value
  // containing a quote or shell metacharacter must not become command syntax.
  const sq = (v: string) => `'${v.replace(/'/g, `'\"'\"'`)}'`;
  const scriptResult = await runOnDb(
    targets,
    `SSO_CLIENT_ID=${sq(clientId)} SSO_CLIENT_SECRET=${sq(clientSecret)} SSO_DISCOVERY_URL=${sq(discoveryUrl)} bash /tmp/configure-apex-sso.sh enable ${sq(options.workspace)}`,
    { timeout: 60000 }
  );
  const automated = !scriptResult.stdout.includes('SSO_MANUAL_STEPS_REQUIRED');

  // 6. Persist state in the service config
  const currentConfig = (service.config as Record<string, unknown>) ?? {};
  const state: ApexSsoState = {
    provider: 'keycloak',
    clientId,
    realm: kc.realm,
    workspace: options.workspace,
    discoveryUrl,
    automated,
    configuredAt: new Date().toISOString(),
  };
  await serviceRepository.update({
    where: { id: serviceId },
    data: { config: { ...currentConfig, apexSso: state } as any },
  });

  return state;
}

/**
 * Revert SSO: delete the Keycloak client (best-effort), print the APEX-side
 * revert steps, remove the sso_* keys from OpenBao, and clear the state.
 */
export async function removeKeycloakSso(serviceId: string): Promise<{ output: string }> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error(`Service not found: ${serviceId}`);

  const currentConfig = (service.config as Record<string, unknown>) ?? {};
  const sso = currentConfig.apexSso as ApexSsoState | undefined;
  if (!sso) throw new Error('SSO is not configured for this service');

  // 1. Delete the KC client (best-effort — revert must still proceed)
  const configService = getConfigService();
  const kc = await configService.getConfig<KcAuthConfig>('auth.keycloak');
  if (kc?.adminUrl && kc.adminUser && kc.adminPassword && sso.realm) {
    try {
      const token = await getKcAdminToken(kc.adminUrl, kc.adminUser, kc.adminPassword);
      const adminBase = `${kc.adminUrl}/admin/realms/${sso.realm}`;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const findRes = await fetch(
        `${adminBase}/clients?clientId=${encodeURIComponent(sso.clientId)}`,
        { headers }
      );
      const found = (await findRes.json()) as Array<{ id: string }>;
      if (found.length > 0) {
        await fetch(`${adminBase}/clients/${found[0].id}`, { method: 'DELETE', headers });
      }
    } catch {
      // KC cleanup is best-effort
    }
  }

  // 2. APEX-side revert instructions
  const targets = await resolveApexTargets(service);
  await uploadRuntimeScript(targets, 'configure-apex-sso.sh', '/tmp/configure-apex-sso.sh');
  const scriptResult = await runOnDb(
    targets,
    `bash /tmp/configure-apex-sso.sh disable '${sso.workspace}'`,
    { timeout: 60000 }
  );

  // 3. Remove sso_* keys from the secrets manager (merge-write)
  const secretsMgr = await getSecretsManager();
  if (!secretsMgr) throw new Error('Secrets manager not available');
  const existing = (await secretsMgr.readServiceSecrets('apex', serviceId)) ?? {};
  delete existing.sso_client_id;
  delete existing.sso_client_secret;
  delete existing.sso_discovery_url;
  await secretsMgr.writeServiceSecrets('apex', serviceId, existing);

  // 4. Clear the persisted state
  const nextConfig = { ...currentConfig };
  delete nextConfig.apexSso;
  await serviceRepository.update({ where: { id: serviceId }, data: { config: nextConfig as any } });

  return { output: scriptResult.stdout.trim() };
}
