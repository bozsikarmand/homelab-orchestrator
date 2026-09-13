import { providerRepository } from '../repositories/provider.js';
import { getConfigService } from './config.js';
import { getOpenBaoClient } from './openbao-factory.js';
import { invalidateEmailCache } from './email.js';
import { writePlatformDockerSecret } from '../lib/docker-secrets.js';
import { SECRET_CONFIG_KEY, type PlatformSecretKey } from '../lib/platform-secret-keys.js';

/**
 * Convert a platform secret key to the OpenBao KV path used by
 * docker-entrypoint.sh and deploy-from-bootstrap.sh.
 */
function platformSecretToOpenBaoPath(key: PlatformSecretKey): string {
  return `orchestrator/platform/${key.toLowerCase()}`;
}

/**
 * Persist a rotated platform secret to all authoritative stores and fallbacks.
 * - SystemConfig (encrypted via OpenBao Transit) — authoritative
 * - OpenBao KV mirror — consumed by docker-entrypoint.sh
 * - Docker secret file — consumed by docker-entrypoint.sh when writable
 */
async function persistRotatedSecret(key: PlatformSecretKey, value: string): Promise<string[]> {
  const warnings: string[] = [];
  const configService = getConfigService();

  try {
    await configService.setConfig(SECRET_CONFIG_KEY[key], value, true);
  } catch (err: any) {
    warnings.push(`Failed to store ${key} in SystemConfig: ${err.message}`);
  }

  const bao = await getOpenBaoClient();
  if (bao) {
    const openbaoPath = platformSecretToOpenBaoPath(key);
    try {
      const existing = (await bao.readKv(openbaoPath)) ?? {};
      await bao.writeKv(openbaoPath, { ...existing, value });
    } catch (err: any) {
      warnings.push(`Failed to mirror ${key} to OpenBao KV (${openbaoPath}): ${err.message}`);
    }
  }

  if (!writePlatformDockerSecret(key, value)) {
    warnings.push(`Docker secret file for ${key} is not writable (expected in production).`);
  }

  return warnings;
}

export interface ExternalRotationResult {
  key: string;
  newPrefix: string;
  oldRevoked: boolean;
  warnings: string[];
}

interface ResendApiKeyResponse {
  id: string;
  token: string;
  name: string;
}

interface ResendApiKeyListItem {
  id: string;
  name: string;
  created_at: string;
}

/**
 * Rotate a Resend API key using the Resend REST API.
 *
 * Flow:
 * 1. List existing API keys to find the id of the current key.
 * 2. Create a new API key.
 * 3. Persist the new key to SystemConfig, OpenBao KV mirror and Docker secret.
 * 4. Validate the new key by listing API keys again.
 * 5. Revoke the old key by id.
 */
export async function rotateResendApiKey(): Promise<ExternalRotationResult> {
  const currentKey = process.env.SMTP_PASS;
  if (!currentKey) {
    throw new Error('SMTP_PASS is not configured; cannot rotate Resend API key');
  }

  const warnings: string[] = [];

  // 1. Find the id of the current key.
  let oldKeyId: string | undefined;
  try {
    const list = await resendRequest<{ data: ResendApiKeyListItem[] }>(
      currentKey,
      'GET',
      '/api-keys'
    );
    // Resend only exposes key ids and names; the secret itself is not returned.
    // We assume the most recently created key matching the configured name is the current one.
    // If the name is not known, we revoke the oldest key that is not the one we just created.
    const sorted = [...(list.data ?? [])].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );
    if (sorted.length > 0) {
      oldKeyId = sorted[sorted.length - 1].id;
    }
  } catch (err: any) {
    warnings.push(`Could not list existing Resend API keys: ${err.message}`);
  }

  // 2. Create a new API key.
  const created = await resendRequest<ResendApiKeyResponse>(currentKey, 'POST', '/api-keys', {
    name: `homelab-orchestrator-${Date.now()}`,
    permissions: { access: 'sending_access' },
  });

  if (!created.token) {
    throw new Error('Resend API did not return a new API key token');
  }

  const newKey = created.token;
  const newPrefix = `${newKey.slice(0, 4)}****${newKey.slice(-4)}`;

  // 3. Persist the new key to SystemConfig, OpenBao KV mirror, and Docker secret.
  const persistWarnings = await persistRotatedSecret('SMTP_PASS', newKey);
  warnings.push(...persistWarnings);

  await invalidateEmailCache();

  // 4. Validate the new key.
  try {
    await resendRequest<{ data: ResendApiKeyListItem[] }>(newKey, 'GET', '/api-keys');
  } catch (err: any) {
    throw new Error(`New Resend API key appears invalid: ${err.message}`);
  }

  // 5. Revoke the old key.
  let oldRevoked = false;
  if (oldKeyId) {
    try {
      await resendRequest(newKey, 'DELETE', `/api-keys/${oldKeyId}`);
      oldRevoked = true;
    } catch (err: any) {
      warnings.push(`Failed to revoke old Resend API key (${oldKeyId}): ${err.message}`);
    }
  } else {
    warnings.push('Could not determine old Resend API key id; manual cleanup may be required');
  }

  return { key: 'SMTP_PASS', newPrefix, oldRevoked, warnings };
}

async function resendRequest<T>(
  apiKey: string,
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const res = await fetch(`https://api.resend.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => 'Unknown error');
    throw new Error(`Resend API ${method} ${path}: ${res.status} ${text}`);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return res.json() as T;
}

// =============================================================================
// Proxmox VE API token rotation
// =============================================================================

interface ProxmoxTokenParts {
  user: string;
  realm: string;
  tokenName: string;
  tokenSecret: string;
}

/**
 * Parse a Proxmox API token from the .env format:
 *   user@realm!tokenName=tokenSecret
 */
function parseProxmoxToken(token: string): ProxmoxTokenParts {
  const bangIndex = token.indexOf('!');
  const eqIndex = token.indexOf('=');

  if (bangIndex === -1 || eqIndex === -1 || eqIndex < bangIndex) {
    throw new Error('Invalid Proxmox API token format. Expected: user@realm!tokenName=tokenSecret');
  }

  const userAndRealm = token.substring(0, bangIndex);
  const tokenName = token.substring(bangIndex + 1, eqIndex);
  const tokenSecret = token.substring(eqIndex + 1);
  const [user, realm] = userAndRealm.split('@');

  if (!user || !realm || !tokenName || !tokenSecret) {
    throw new Error('Invalid Proxmox API token format');
  }

  return { user, realm, tokenName, tokenSecret };
}

/**
 * Rotate a Proxmox VE API token using the Proxmox REST API.
 *
 * Flow:
 * 1. POST /access/users/{user}/token/{token-name} to generate a new token secret.
 * 2. Persist the new token to SystemConfig, OpenBao KV mirror and Docker secret.
 * 3. Optionally update the provider credentials in the database if a Proxmox provider exists.
 * 4. DELETE /access/users/{user}/token/{token-name} to revoke the old token.
 *
 * To avoid the ambiguity of whether POST overwrites an existing token, we create a
 * new token with a unique name, update the stored credentials, then delete the old
 * token using the new one.
 */
export async function rotateProxmoxApiToken(): Promise<ExternalRotationResult> {
  const currentToken = process.env.PVE_API_TOKEN;
  if (!currentToken) {
    throw new Error('PVE_API_TOKEN is not configured; cannot rotate Proxmox API token');
  }

  const parts = parseProxmoxToken(currentToken);
  const endpoint = process.env.PVE_ENDPOINT;
  // F-P2-005: insecure TLS is only allowed in non-production environments.
  const insecureTls =
    process.env.NODE_ENV !== 'production' && process.env.PVE_INSECURE_TLS === 'true';

  if (!endpoint) {
    throw new Error('PVE_ENDPOINT is not configured; cannot rotate Proxmox API token');
  }

  const warnings: string[] = [];

  // 1. Create a new token with a unique name using the current token.
  const newTokenName = `deploy-${Date.now()}`;
  const newSecret = await proxmoxRequest<string>(
    endpoint,
    currentToken,
    insecureTls,
    'POST',
    `/access/users/${encodeURIComponent(`${parts.user}@${parts.realm}`)}/token/${encodeURIComponent(newTokenName)}`,
    {}
  );

  const newTokenId = `${parts.user}@${parts.realm}!${newTokenName}`;
  const newToken = `${newTokenId}=${newSecret}`;
  const newPrefix = `${newToken.slice(0, 8)}****${newToken.slice(-8)}`;

  // 2. Persist the new token to SystemConfig, OpenBao KV mirror and Docker secret.
  const persistWarnings = await persistRotatedSecret('PVE_API_TOKEN', newToken);
  warnings.push(...persistWarnings);

  // 3. Update any stored provider credentials that use the old token.
  try {
    const oldTokenId = `${parts.user}@${parts.realm}!${parts.tokenName}`;
    const providers = await providerRepository.findMany({
      where: { type: 'PROXMOX' },
    });
    for (const provider of providers) {
      const creds = (provider.credentials ?? {}) as Record<string, unknown>;
      if (creds.apiToken === currentToken || creds.tokenId === oldTokenId) {
        await providerRepository.update({
          where: { id: provider.id },
          data: {
            credentials: {
              ...creds,
              apiToken: newToken,
              tokenId: newTokenId,
              tokenSecret: newSecret,
            },
          },
        });
      }
    }
  } catch (err: any) {
    warnings.push(`Failed to update stored Proxmox provider credentials: ${err.message}`);
  }

  // 4. Revoke the old token using the new token.
  let oldRevoked = false;
  try {
    await proxmoxRequest(
      endpoint,
      newToken,
      insecureTls,
      'DELETE',
      `/access/users/${encodeURIComponent(`${parts.user}@${parts.realm}`)}/token/${encodeURIComponent(parts.tokenName)}`
    );
    oldRevoked = true;
  } catch (err: any) {
    warnings.push(`Failed to revoke old Proxmox token: ${err.message}`);
  }

  return { key: 'PVE_API_TOKEN', newPrefix, oldRevoked, warnings };
}

async function proxmoxRequest<T>(
  endpoint: string,
  token: string,
  insecureTls: boolean,
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const url = `${endpoint.replace(/\/+$/, '')}/api2/json${path}`;

  const headers: Record<string, string> = {
    Authorization: `PVEAPIToken=${token}`,
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  };

  let response: Response;

  if (insecureTls) {
    const undici = await import('undici');
    response = (await undici.fetch(url, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      dispatcher: new undici.Agent({ connect: { rejectUnauthorized: false } }),
    } as any)) as unknown as Response;
  } else {
    response = await fetch(url, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  if (!response.ok) {
    const text = await response.text().catch(() => 'Unknown error');
    throw new Error(`Proxmox API ${method} ${path}: ${response.status} ${text}`);
  }

  const json = (await response.json()) as { data: T };
  return json.data;
}
