import { getConfigService } from './config.js';
import { prisma } from '../lib/prisma.js';
import { decrypt } from './config.js';

interface OpenBaoConfig {
  url: string;
  token: string;
}

interface KvReadResponse {
  data: {
    data: Record<string, string>;
    metadata: {
      created_time: string;
      version: number;
    };
  };
}

/**
 * OpenBao KV v2 client for storing and retrieving service secrets.
 *
 * Path convention: `secret/data/services/<serviceSlug>/<instanceId>`
 * Each service instance gets its own secret with all credentials as key-value pairs.
 */
export class OpenBaoClient {
  private url: string;
  private token: string;

  constructor(config: OpenBaoConfig) {
    this.url = config.url.replace(/\/+$/, '');
    this.token = config.token;
  }

  /**
   * Write secrets for a service instance.
   * Uses KV v2 API: PUT /v1/{mount}/data/{path}
   */
  async writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>,
  ): Promise<void> {
    const path = `services/${serviceSlug}/${instanceId}`;
    await this.kvPut(path, secrets);
  }

  /**
   * Read secrets for a service instance.
   * Returns null if the secret doesn't exist.
   */
  async readServiceSecrets(
    serviceSlug: string,
    instanceId: string,
  ): Promise<Record<string, string> | null> {
    const path = `services/${serviceSlug}/${instanceId}`;
    return this.kvGet(path);
  }

  /**
   * Delete secrets for a service instance (on destroy).
   * Uses KV v2 metadata delete to permanently remove all versions.
   */
  async deleteServiceSecrets(
    serviceSlug: string,
    instanceId: string,
  ): Promise<void> {
    const path = `services/${serviceSlug}/${instanceId}`;
    await this.kvDeleteMetadata(path);
  }

  /**
   * Check if OpenBao is reachable and the token is valid.
   */
  async healthCheck(): Promise<{ healthy: boolean; version?: string; error?: string }> {
    try {
      const res = await fetch(`${this.url}/v1/sys/health`, {
        headers: { 'X-Vault-Token': this.token },
      });
      if (res.ok) {
        const data = await res.json() as any;
        return { healthy: true, version: data.version };
      }
      // 429 = standby, 472 = perf standby, 473 = DR secondary — all healthy
      if ([429, 472, 473].includes(res.status)) {
        return { healthy: true };
      }
      return { healthy: false, error: `HTTP ${res.status}` };
    } catch (err: any) {
      return { healthy: false, error: err.message };
    }
  }

  // --- Generic API request (for Database Engine, AppRole, etc.) ---

  /**
   * Make an authenticated request to any OpenBao API path.
   */
  async request<T = unknown>(
    path: string,
    options: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    const fetchOptions: RequestInit = {
      method: options.method || 'GET',
      headers: {
        'X-Vault-Token': this.token,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
    };
    if (options.body) {
      fetchOptions.body = JSON.stringify(options.body);
    }

    const res = await fetch(`${this.url}/v1/${path}`, fetchOptions);

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`OpenBao ${options.method || 'GET'} ${path}: ${res.status} ${body}`);
    }
    if (res.status === 204) return undefined as T;
    return res.json() as Promise<T>;
  }

  /**
   * Request that returns null on 404 instead of throwing.
   */
  async requestOptional<T = unknown>(
    path: string,
    options: { method?: string; body?: unknown } = {},
  ): Promise<T | null> {
    const fetchOptions: RequestInit = {
      method: options.method || 'GET',
      headers: {
        'X-Vault-Token': this.token,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
    };
    if (options.body) {
      fetchOptions.body = JSON.stringify(options.body);
    }

    const res = await fetch(`${this.url}/v1/${path}`, fetchOptions);
    if (res.status === 404) return null;
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`OpenBao ${options.method || 'GET'} ${path}: ${res.status} ${body}`);
    }
    if (res.status === 204) return undefined as T;
    return res.json() as Promise<T>;
  }

  // --- Per-VM AppRole management (for OpenBao Agent on VMs) ---

  /**
   * Create a scoped AppRole for a VM with minimal required permissions.
   */
  async createVmAppRole(params: {
    serviceId: string;
    vmRole: 'db' | 'web' | 'proxy' | 'app';
  }): Promise<{ roleId: string; secretId: string }> {
    const roleName = `vm-${params.vmRole}-${params.serviceId}`;
    const policyName = `${roleName}-policy`;

    // Build policy — scope to this service's secret path + database engine
    const policyHcl = `
# Read service secrets from KV
path "${this.mount}/data/services/*/${params.serviceId}" {
  capabilities = ["read"]
}
# Database dynamic credentials
path "database/creds/${params.serviceId}-*" {
  capabilities = ["read"]
}
# Lease renewal
path "sys/leases/renew" {
  capabilities = ["update"]
}`;

    await this.request(`sys/policies/acl/${policyName}`, {
      method: 'PUT',
      body: { policy: policyHcl },
    });

    await this.request(`auth/approle/role/${roleName}`, {
      method: 'POST',
      body: {
        policies: [policyName],
        token_ttl: '1h',
        token_max_ttl: '4h',
        secret_id_num_uses: 0,
        token_num_uses: 0,
      },
    });

    const roleIdRes = await this.request<{ data: { role_id: string } }>(
      `auth/approle/role/${roleName}/role-id`,
    );
    const secretIdRes = await this.request<{ data: { secret_id: string } }>(
      `auth/approle/role/${roleName}/secret-id`,
      { method: 'POST' },
    );

    return {
      roleId: roleIdRes.data.role_id,
      secretId: secretIdRes.data.secret_id,
    };
  }

  /**
   * Delete a VM's AppRole and policy.
   */
  async deleteVmAppRole(serviceId: string, vmRole: string): Promise<void> {
    const roleName = `vm-${vmRole}-${serviceId}`;
    try { await this.request(`auth/approle/role/${roleName}`, { method: 'DELETE' }); } catch { /* ignore */ }
    try { await this.request(`sys/policies/acl/${roleName}-policy`, { method: 'DELETE' }); } catch { /* ignore */ }
  }

  // --- KV v2 low-level operations ---

  private get mount(): string {
    return 'secret'; // default KV v2 mount path
  }

  private async kvPut(path: string, data: Record<string, string>): Promise<void> {
    const res = await fetch(`${this.url}/v1/${this.mount}/data/${path}`, {
      method: 'POST',
      headers: {
        'X-Vault-Token': this.token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ data }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`OpenBao KV write failed (${res.status}): ${body}`);
    }
  }

  private async kvGet(path: string): Promise<Record<string, string> | null> {
    const res = await fetch(`${this.url}/v1/${this.mount}/data/${path}`, {
      headers: { 'X-Vault-Token': this.token },
    });

    if (res.status === 404) return null;

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`OpenBao KV read failed (${res.status}): ${body}`);
    }

    const json = (await res.json()) as KvReadResponse;
    return json.data.data;
  }

  private async kvDeleteMetadata(path: string): Promise<void> {
    const res = await fetch(`${this.url}/v1/${this.mount}/metadata/${path}`, {
      method: 'DELETE',
      headers: { 'X-Vault-Token': this.token },
    });

    // 404 is fine — secret may not exist
    if (!res.ok && res.status !== 404) {
      const body = await res.text();
      throw new Error(`OpenBao KV delete failed (${res.status}): ${body}`);
    }
  }
}

/**
 * Get OpenBao client configured from system settings.
 * Returns null if OpenBao is not configured or not available.
 */
export async function getOpenBaoClient(): Promise<OpenBaoClient | null> {
  const configService = getConfigService();
  const config = await configService.getConfig<OpenBaoConfig>('secrets.openbao');

  if (config?.url && config?.token) {
    return new OpenBaoClient(config);
  }

  // Auto-detect from deployed OpenBao service instance
  return autoDetectOpenBao();
}

/**
 * Try to detect OpenBao from a deployed service instance.
 * Looks for a running service with catalogSlug 'openbao' and extracts
 * the API address and root token from its outputs/credentials.
 */
async function autoDetectOpenBao(): Promise<OpenBaoClient | null> {
  const service = await prisma.service.findFirst({
    where: {
      catalogSlug: 'openbao',
      status: 'RUNNING',
    },
    select: {
      ipAddress: true,
      outputs: true,
      credentials: true,
    },
  });

  if (!service) return null;

  // Get API URL from outputs or IP
  const outputs = service.outputs as Record<string, any> | null;
  let url = outputs?.api_addr?.value ?? outputs?.api_addr;
  if (!url && service.ipAddress) {
    url = `http://${service.ipAddress}:8200`;
  }
  if (!url) return null;

  // Get root token from collected credentials
  if (!service.credentials) return null;

  try {
    const creds = JSON.parse(decrypt(service.credentials));
    // postDeploy collects init_output which contains root_token
    const initOutput = creds.init_output;
    let rootToken: string | undefined;

    if (typeof initOutput === 'string') {
      try {
        const parsed = JSON.parse(initOutput);
        rootToken = parsed.root_token;
      } catch {
        rootToken = initOutput;
      }
    } else if (initOutput?.root_token) {
      rootToken = initOutput.root_token;
    }

    if (!rootToken) return null;

    // Cache the auto-detected config so we don't parse credentials every time
    const configService = getConfigService();
    await configService.setConfig('secrets.openbao', { url, token: rootToken }, true);

    return new OpenBaoClient({ url, token: rootToken });
  } catch {
    return null;
  }
}

/**
 * Check if OpenBao secrets backend is available.
 */
export async function isOpenBaoAvailable(): Promise<boolean> {
  const client = await getOpenBaoClient();
  if (!client) return false;
  const health = await client.healthCheck();
  return health.healthy;
}

/**
 * Extract password-type variables from service definition + effective config.
 * Returns a flat map of variable names to their generated/provided values.
 */
export function extractSecrets(
  definition: { variables?: Array<{ name: string; type: string }> },
  effectiveConfig: Record<string, unknown>,
): Record<string, string> {
  const secrets: Record<string, string> = {};

  for (const variable of definition.variables ?? []) {
    if (variable.type === 'password' && effectiveConfig[variable.name]) {
      secrets[variable.name] = String(effectiveConfig[variable.name]);
    }
  }

  return secrets;
}
