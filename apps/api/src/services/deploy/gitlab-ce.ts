/**
 * GitLab CE / Runner deployment helpers.
 *
 * - Creates a Keycloak OIDC client for GitLab CE before Terraform apply.
 * - Fetches the GitLab Runner token from OpenBao before Runner deploy.
 */

import { serviceRepository } from '../../repositories/service.js';
import { getSecretsManager } from '../secrets-manager.js';
import type { JobLogger } from '../../jobs/log.js';

interface KeycloakClientOptions {
  orgId: string;
  serviceId: string;
  keycloakServiceId?: string;
  keycloakRealm?: string;
  keycloakClientId?: string;
  gitlabDomain: string;
  logger: JobLogger;
}

interface RunnerTokenOptions {
  orgId: string;
  gitlabCeServiceId?: string;
  logger: JobLogger;
}

interface RunnerTokenResult {
  token: string;
  gitlabUrl: string;
}

/**
 * Find the Keycloak service instance for an org.
 */
async function findKeycloakService(orgId: string, preferredId?: string) {
  if (preferredId) {
    const svc = await serviceRepository.findUnique({
      where: { id: preferredId },
      select: { id: true, name: true, ipAddress: true, outputs: true, status: true },
    });
    if (svc) return svc;
  }
  return serviceRepository.findFirst({
    where: { orgId, catalogSlug: 'keycloak', status: 'RUNNING' },
    orderBy: { createdAt: 'desc' },
    select: { id: true, name: true, ipAddress: true, outputs: true, status: true },
  });
}

/**
 * Find the GitLab CE service instance for an org.
 */
async function findGitlabCeService(orgId: string, preferredId?: string) {
  if (preferredId) {
    const svc = await serviceRepository.findUnique({
      where: { id: preferredId },
      select: { id: true, name: true, ipAddress: true, outputs: true, status: true },
    });
    if (svc) return svc;
  }
  return serviceRepository.findFirst({
    where: { orgId, catalogSlug: 'gitlab-ce', status: 'RUNNING' },
    orderBy: { createdAt: 'desc' },
    select: { id: true, name: true, ipAddress: true, outputs: true, status: true },
  });
}

/**
 * Build a Keycloak admin API URL from service outputs.
 * Prefers the admin_url output; falls back to https://<ip>:8443.
 */
function getKeycloakBaseUrl(service: { ipAddress: string | null; outputs: unknown }): string {
  const outputs = (service.outputs as Record<string, unknown> | null) ?? {};
  const adminUrl = outputs.admin_url ?? outputs.keycloak_url;
  if (typeof adminUrl === 'string' && adminUrl.startsWith('http')) {
    return adminUrl.replace(/\/$/, '');
  }
  return `https://${service.ipAddress}:8443`;
}

/**
 * Obtain a Keycloak admin token via the master realm.
 */
async function getKeycloakAdminToken(
  baseUrl: string,
  adminUser: string,
  adminPassword: string
): Promise<string> {
  const undici = await import('undici');
  const params = new URLSearchParams();
  params.append('grant_type', 'password');
  params.append('client_id', 'admin-cli');
  params.append('username', adminUser);
  params.append('password', adminPassword);

  const res = await undici.fetch(`${baseUrl}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
    dispatcher: new undici.Agent({ connect: { rejectUnauthorized: false } }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Keycloak admin token request failed: ${res.status} ${body}`);
  }

  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

/**
 * Create a Keycloak OIDC client for GitLab CE and return its secret.
 */
async function createKeycloakClient(
  baseUrl: string,
  adminToken: string,
  realm: string,
  clientId: string,
  redirectUris: string[]
): Promise<string> {
  const undici = await import('undici');
  const headers = {
    Authorization: `Bearer ${adminToken}`,
    'Content-Type': 'application/json',
  };

  // Check if client already exists
  const listRes = await undici.fetch(
    `${baseUrl}/admin/realms/${realm}/clients?clientId=${encodeURIComponent(clientId)}`,
    { headers, dispatcher: new undici.Agent({ connect: { rejectUnauthorized: false } }) }
  );
  if (!listRes.ok) {
    const body = await listRes.text();
    throw new Error(`Keycloak client list failed: ${listRes.status} ${body}`);
  }
  const existing = (await listRes.json()) as Array<{ id: string }>;

  let clientInternalId: string;

  if (existing.length > 0 && existing[0]?.id) {
    clientInternalId = existing[0].id;
  } else {
    const createRes = await undici.fetch(`${baseUrl}/admin/realms/${realm}/clients`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clientId,
        name: 'GitLab CE',
        description: 'OIDC client for GitLab CE SSO',
        enabled: true,
        protocol: 'openid-connect',
        publicClient: false,
        standardFlowEnabled: true,
        directAccessGrantsEnabled: false,
        serviceAccountsEnabled: false,
        redirectUris,
        webOrigins: ['+'],
        attributes: {
          'post.logout.redirect.uris': '+',
        },
      }),
      dispatcher: new undici.Agent({ connect: { rejectUnauthorized: false } }),
    });

    if (!createRes.ok && createRes.status !== 201 && createRes.status !== 204) {
      const body = await createRes.text();
      throw new Error(`Keycloak client creation failed: ${createRes.status} ${body}`);
    }

    // Fetch the newly created client to get its internal ID
    const listAfter = await undici.fetch(
      `${baseUrl}/admin/realms/${realm}/clients?clientId=${encodeURIComponent(clientId)}`,
      { headers, dispatcher: new undici.Agent({ connect: { rejectUnauthorized: false } }) }
    );
    const created = (await listAfter.json()) as Array<{ id: string }>;
    if (!created.length || !created[0]?.id) {
      throw new Error('Keycloak client was created but internal ID could not be determined');
    }
    clientInternalId = created[0].id;
  }

  // Retrieve client secret
  const secretRes = await undici.fetch(
    `${baseUrl}/admin/realms/${realm}/clients/${clientInternalId}/client-secret`,
    { headers, dispatcher: new undici.Agent({ connect: { rejectUnauthorized: false } }) }
  );
  if (!secretRes.ok) {
    const body = await secretRes.text();
    throw new Error(`Keycloak client secret retrieval failed: ${secretRes.status} ${body}`);
  }
  const secretData = (await secretRes.json()) as { value?: string };
  if (!secretData.value) {
    throw new Error('Keycloak client secret response did not contain a value');
  }
  return secretData.value;
}

/**
 * Configure Keycloak OIDC for a GitLab CE service.
 *
 * Creates the OIDC client in Keycloak, stores the client secret in OpenBao,
 * and returns the secret so it can be passed to Terraform.
 */
export async function configureKeycloakOidcForGitlab(
  options: KeycloakClientOptions
): Promise<string | null> {
  const {
    orgId,
    serviceId,
    keycloakServiceId,
    keycloakRealm = 'homelab',
    keycloakClientId = 'gitlab-ce',
    gitlabDomain,
    logger,
  } = options;

  const keycloakService = await findKeycloakService(orgId, keycloakServiceId);
  if (!keycloakService) {
    await logger.warn('No running Keycloak service found; skipping OIDC configuration');
    return null;
  }

  await logger.info(`Using Keycloak service: ${keycloakService.name} (${keycloakService.id})`);

  const secretsMgr = await getSecretsManager();
  if (!secretsMgr) {
    await logger.warn('Secrets manager not available; skipping OIDC configuration');
    return null;
  }

  // Read Keycloak admin credentials from the secrets manager
  const keycloakSecrets = await secretsMgr.readServiceSecrets('keycloak', keycloakService.id);
  if (!keycloakSecrets) {
    await logger.warn('No Keycloak secrets found; skipping OIDC configuration');
    return null;
  }

  const adminUser = keycloakSecrets.admin_user ?? keycloakSecrets.keycloak_admin_user ?? 'admin';
  const adminPassword = keycloakSecrets.admin_password ?? keycloakSecrets.keycloak_admin_password;
  if (!adminPassword) {
    await logger.warn('Keycloak admin password not found; skipping OIDC configuration');
    return null;
  }

  const baseUrl = getKeycloakBaseUrl(keycloakService);
  await logger.info(`Connecting to Keycloak admin API at ${baseUrl}`);

  try {
    const adminToken = await getKeycloakAdminToken(baseUrl, adminUser, adminPassword);
    const redirectUris = [`https://${gitlabDomain}/users/auth/openid_connect/callback`];

    const clientSecret = await createKeycloakClient(
      baseUrl,
      adminToken,
      keycloakRealm,
      keycloakClientId,
      redirectUris
    );

    // Store the client secret in the secrets manager for the GitLab CE service
    const existing = (await secretsMgr.readServiceSecrets('gitlab-ce', serviceId)) ?? {};
    await secretsMgr.writeServiceSecrets('gitlab-ce', serviceId, {
      ...existing,
      keycloak_client_secret: clientSecret,
      keycloak_issuer_url: `${baseUrl}/realms/${keycloakRealm}`,
    });

    await logger.info(`Keycloak OIDC client configured and secret stored in ${secretsMgr.backend}`);
    return clientSecret;
  } catch (err: any) {
    await logger.warn(`Failed to configure Keycloak OIDC: ${err.message}`);
    return null;
  }
}

/**
 * Fetch the GitLab Runner token and internal GitLab URL for a GitLab Runner service.
 */
export async function fetchGitlabRunnerToken(
  options: RunnerTokenOptions
): Promise<RunnerTokenResult | null> {
  const { orgId, gitlabCeServiceId, logger } = options;

  const gitlabService = await findGitlabCeService(orgId, gitlabCeServiceId);
  if (!gitlabService) {
    await logger.warn('No running GitLab CE service found; cannot fetch runner token');
    return null;
  }

  await logger.info(`Using GitLab CE service: ${gitlabService.name} (${gitlabService.id})`);

  const secretsMgr = await getSecretsManager();
  if (!secretsMgr) {
    await logger.warn('Secrets manager not available; cannot fetch runner token');
    return null;
  }

  const secrets = await secretsMgr.readServiceSecrets('gitlab-ce', gitlabService.id);
  if (!secrets || !secrets.runner_token) {
    await logger.warn('No runner_token found for GitLab CE service');
    return null;
  }

  // Prefer internal IP for runner registration
  const gitlabUrl = gitlabService.ipAddress
    ? `http://${gitlabService.ipAddress}:8080`
    : 'http://192.168.100.201:8080';

  return { token: secrets.runner_token, gitlabUrl };
}
