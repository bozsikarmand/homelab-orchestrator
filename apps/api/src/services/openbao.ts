import { serviceRepository } from '../repositories/service.js';
import { systemConfigRepository } from '../repositories/systemConfig.js';
import { getConfigService } from './config.js';
import { decrypt } from './config.js';

interface OpenBaoConfig {
  url: string;
  token: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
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
  private cfAccessClientId?: string;
  private cfAccessClientSecret?: string;

  constructor(config: OpenBaoConfig) {
    this.url = config.url.replace(/\/+$/, '');
    this.token = config.token;
    this.cfAccessClientId = config.cfAccessClientId;
    this.cfAccessClientSecret = config.cfAccessClientSecret;
  }

  /** Fetch with configurable TLS verification for internal OpenBao HTTPS. */
  private async fetch(url: string, options: RequestInit = {}): Promise<Response> {
    if (url.startsWith('https://')) {
      const undici = await import('undici');
      // F-P2-005: insecure TLS is only allowed in non-production environments.
      // In production the certificate must be valid; use OPENBAO_CA_CERT_PATH to
      // trust a private CA if needed.
      const isProduction = process.env.NODE_ENV === 'production';
      const skipVerify = !isProduction && process.env.OPENBAO_SKIP_TLS_VERIFY === 'true';
      const caCertPath = process.env.OPENBAO_CA_CERT_PATH;

      let ca: string | undefined;
      if (caCertPath) {
        const fs = await import('fs');
        ca = fs.readFileSync(caCertPath, 'utf-8');
      }

      return undici.fetch(url, {
        ...(options as any),
        dispatcher: new undici.Agent({
          connect: {
            rejectUnauthorized: !skipVerify,
            ...(ca ? { ca } : {}),
          },
        }),
      } as any) as unknown as Response;
    }
    return fetch(url, options);
  }

  private get cfAccessHeaders(): Record<string, string> {
    if (this.cfAccessClientId && this.cfAccessClientSecret) {
      return {
        'CF-Access-Client-Id': this.cfAccessClientId,
        'CF-Access-Client-Secret': this.cfAccessClientSecret,
      };
    }
    return {};
  }

  /**
   * Write secrets for a service instance.
   * Uses KV v2 API: PUT /v1/{mount}/data/{path}
   */
  async writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>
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
    instanceId: string
  ): Promise<Record<string, string> | null> {
    const path = `services/${serviceSlug}/${instanceId}`;
    return this.kvGet(path);
  }

  /**
   * Delete secrets for a service instance (on destroy).
   * Uses KV v2 metadata delete to permanently remove all versions.
   */
  async deleteServiceSecrets(serviceSlug: string, instanceId: string): Promise<void> {
    const path = `services/${serviceSlug}/${instanceId}`;
    await this.kvDeleteMetadata(path);
  }

  // --- Token management ---

  /**
   * Create a new root token. Requires a token with root policy.
   * Returns the new client token.
   */
  async createRootToken(): Promise<string> {
    const result = await this.request<{ auth: { client_token: string } }>('auth/token/create', {
      method: 'POST',
      body: {
        policies: ['root'],
        ttl: '0',
        renewable: false,
        no_parent: true,
      },
    });
    return result.auth.client_token;
  }

  /**
   * Create a service token scoped to the given policies.
   */
  async createServiceToken(
    policies: string[],
    displayName: string,
    ttl = '8760h'
  ): Promise<string> {
    const result = await this.request<{ auth: { client_token: string } }>('auth/token/create', {
      method: 'POST',
      body: {
        policies,
        ttl,
        display_name: displayName,
        renewable: true,
      },
    });
    return result.auth.client_token;
  }

  /**
   * Revoke a specific token (requires sufficient privileges).
   */
  async revokeToken(token: string): Promise<void> {
    await this.request('auth/token/revoke', {
      method: 'POST',
      body: { token },
    });
  }

  /**
   * Revoke the token currently used by this client.
   */
  async revokeSelfToken(): Promise<void> {
    await this.request('auth/token/revoke-self', { method: 'POST' });
  }

  /**
   * Ensure the client is not using a root token. If the current token has the
   * root policy, create a long-lived orchestrator-scoped token and return it.
   * The caller is responsible for persisting the scoped token.
   *
   * This is the F-P2d-003 mitigation: the orchestrator panel should never hold
   * the OpenBao root token.
   *
   * Returns the new scoped token, `null` if the current token is already
   * non-root, or throws if the current token is root but cannot be narrowed.
   */
  async ensureOrchestratorToken(): Promise<string | null> {
    let self: { data?: { policies?: string[] } };
    try {
      self = await this.request<{ data?: { policies?: string[] } }>('auth/token/lookup-self');
    } catch {
      return null;
    }
    const policies = self.data?.policies ?? [];
    if (!policies.includes('root')) {
      return null;
    }

    const policyName = 'homelab-orchestrator';
    const policyHcl = `
# Manage orchestrator service secrets
path "secret/data/services/+/+" {
  capabilities = ["create", "read", "update", "delete"]
}
path "secret/metadata/services/+/+" {
  capabilities = ["delete"]
}
# Manage VM AppRoles and their policies
path "auth/approle/role/+" {
  capabilities = ["create", "read", "update", "delete"]
}
path "auth/approle/role/+/role-id" {
  capabilities = ["read"]
}
path "auth/approle/role/+/secret-id" {
  capabilities = ["create", "update"]
}
# F-P2-013: scope policy management to only the orchestrator's own policy;
# never grant wildcard write access to sys/policies/acl/+.
path "sys/policies/acl/homelab-orchestrator" {
  capabilities = ["create", "read", "update", "delete"]
}
`;

    try {
      await this.request(`sys/policies/acl/${policyName}`, {
        method: 'PUT',
        body: { policy: policyHcl },
      });

      const tokenRes = await this.request<{ auth: { client_token: string } }>('auth/token/create', {
        method: 'POST',
        body: {
          policies: [policyName],
          display_name: 'homelab-orchestrator',
          ttl: '8760h',
          renewable: true,
          no_default_policy: true,
        },
      });
      return tokenRes.auth.client_token;
    } catch (err) {
      throw new Error(
        `OpenBao root token cannot be narrowed to orchestrator scope: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // --- Generic KV v2 helpers ---

  /**
   * Write data to an arbitrary KV v2 path.
   */
  async writeKv(path: string, data: Record<string, string>): Promise<void> {
    await this.request(`${this.mount}/data/${path}`, {
      method: 'POST',
      body: { data },
    });
  }

  /**
   * Read data from an arbitrary KV v2 path.
   */
  async readKv(path: string): Promise<Record<string, string> | null> {
    const result = await this.requestOptional<KvReadResponse>(`${this.mount}/data/${path}`);
    return result?.data?.data ?? null;
  }

  /**
   * Encrypt plaintext using the OpenBao Transit engine.
   * Returns the raw ciphertext string (including vault prefix).
   */
  async transitEncrypt(plaintext: string, keyName = 'config-encryption'): Promise<string> {
    const b64 = Buffer.from(plaintext, 'utf8').toString('base64');
    const result = await this.request<{ data: { ciphertext: string } }>(
      `${this.url}/v1/transit/encrypt/${keyName}`,
      {
        method: 'POST',
        body: { plaintext: b64 },
      }
    );
    return result.data.ciphertext;
  }

  /**
   * Decrypt a Transit ciphertext using the OpenBao Transit engine.
   */
  async transitDecrypt(ciphertext: string, keyName = 'config-encryption'): Promise<string> {
    const result = await this.request<{ data: { plaintext: string } }>(
      `${this.url}/v1/transit/decrypt/${keyName}`,
      {
        method: 'POST',
        body: { ciphertext },
      }
    );
    return Buffer.from(result.data.plaintext, 'base64').toString('utf8');
  }

  /**
   * Check if OpenBao is reachable and the token is valid.
   */
  async healthCheck(): Promise<{ healthy: boolean; version?: string; error?: string }> {
    try {
      const res = await this.fetch(`${this.url}/v1/sys/health`, {
        headers: { 'X-Vault-Token': this.token, ...this.cfAccessHeaders },
      });
      if (res.ok) {
        const data = (await res.json()) as any;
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
    options: { method?: string; body?: unknown } = {}
  ): Promise<T> {
    const fetchOptions: RequestInit = {
      method: options.method || 'GET',
      headers: {
        'X-Vault-Token': this.token,
        ...this.cfAccessHeaders,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
    };
    if (options.body) {
      fetchOptions.body = JSON.stringify(options.body);
    }

    const res = await this.fetch(`${this.url}/v1/${path}`, fetchOptions);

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
    options: { method?: string; body?: unknown } = {}
  ): Promise<T | null> {
    const fetchOptions: RequestInit = {
      method: options.method || 'GET',
      headers: {
        'X-Vault-Token': this.token,
        ...this.cfAccessHeaders,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
    };
    if (options.body) {
      fetchOptions.body = JSON.stringify(options.body);
    }

    const res = await this.fetch(`${this.url}/v1/${path}`, fetchOptions);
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
    vmIp?: string;
  }): Promise<{ roleId: string; secretId: string }> {
    const roleName = `vm-${params.vmRole}-${params.serviceId}`;
    const policyName = `${roleName}-policy`;

    // Build policy — scope to this service's secret path + database engine.
    //
    // IMPORTANT: in OpenBao/Vault policy paths, `*` is only a wildcard at the
    // END of the path (greedy match for any number of characters). In the
    // middle it's a literal asterisk and matches nothing real. To match a
    // single path segment in any position, use `+`. The previous version of
    // this template used `*` for the catalogSlug segment and silently failed
    // every read with 403 — agents couldn't fetch their own secrets.
    const policyHcl = `
# Read service secrets from KV
path "${this.mount}/data/services/+/${params.serviceId}" {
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

    // F-P2-020: bind the AppRole SecretID and token to the VM IP and allow
    // the SecretID to be used only once. This limits credential replay if the
    // VM role credentials are exfiltrated.
    const roleBody: Record<string, unknown> = {
      policies: [policyName],
      token_ttl: '1h',
      token_max_ttl: '4h',
      secret_id_num_uses: 1,
      token_num_uses: 0,
    };
    if (params.vmIp) {
      const cidr = params.vmIp.includes('/') ? params.vmIp : `${params.vmIp}/32`;
      roleBody.secret_id_bound_cidrs = [cidr];
      roleBody.token_bound_cidrs = [cidr];
    }

    await this.request(`auth/approle/role/${roleName}`, {
      method: 'POST',
      body: roleBody,
    });

    const roleIdRes = await this.request<{ data: { role_id: string } }>(
      `auth/approle/role/${roleName}/role-id`
    );
    const secretIdRes = await this.request<{ data: { secret_id: string } }>(
      `auth/approle/role/${roleName}/secret-id`,
      { method: 'POST' }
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
    try {
      await this.request(`auth/approle/role/${roleName}`, { method: 'DELETE' });
    } catch {
      /* ignore */
    }
    try {
      await this.request(`sys/policies/acl/${roleName}-policy`, { method: 'DELETE' });
    } catch {
      /* ignore */
    }
  }

  // --- KV v2 low-level operations (delegate to request/requestOptional) ---

  private get mount(): string {
    return 'secret'; // default KV v2 mount path
  }

  private async kvPut(path: string, data: Record<string, string>): Promise<void> {
    await this.request(`${this.mount}/data/${path}`, {
      method: 'POST',
      body: { data },
    });
  }

  private async kvGet(path: string): Promise<Record<string, string> | null> {
    const result = await this.requestOptional<KvReadResponse>(`${this.mount}/data/${path}`);
    return result?.data?.data ?? null;
  }

  private async kvDeleteMetadata(path: string): Promise<void> {
    await this.requestOptional(`${this.mount}/metadata/${path}`, { method: 'DELETE' });
  }
}

/**
 * Get OpenBao client configured from system settings.
 * Returns null if OpenBao is not configured or not available.
 */
export async function getOpenBaoClient(): Promise<OpenBaoClient | null> {
  const configService = getConfigService();

  // Avoid recursive Transit decryption: decrypting the OpenBao config through
  // OpenBao itself creates a deadlock because the config stores the root token.
  // Read the raw row and only attempt local decryption; if it is Transit-encrypted,
  // fall back to auto-detection (which cannot use OpenBao either).
  const raw = await systemConfigRepository.findUnique({ where: { key: 'secrets.openbao' } });
  if (raw?.value) {
    let value = raw.value;
    if (value.startsWith('transit:')) {
      return autoDetectOpenBao();
    }
    if (raw.encrypted) {
      try {
        value = decrypt(value);
      } catch {
        return autoDetectOpenBao();
      }
    }
    try {
      const config = JSON.parse(value) as OpenBaoConfig;
      if (config?.url && config?.token) {
        const client = new OpenBaoClient(config);
        let scopedToken: string | null = null;
        try {
          scopedToken = await client.ensureOrchestratorToken();
        } catch {
          // F-P2-004: the panel must never run with the root token. If we
          // cannot mint a scoped token, delete the cached root config and
          // fail closed.
          await configService.deleteConfig('secrets.openbao');
          return null;
        }
        if (scopedToken) {
          // F-P2d-008: never persist the root token. Persist only the
          // orchestrator-scoped token, encrypted via Transit when available.
          const scopedConfig: OpenBaoConfig = { url: config.url, token: scopedToken };
          await configService.setConfig('secrets.openbao', scopedConfig, true);
          return new OpenBaoClient(scopedConfig);
        }
        // The existing token is already non-root (e.g. a previously scoped
        // token). It is safe to keep using it.
        return client;
      }
    } catch {}
  }

  // Auto-detect from deployed OpenBao service instance
  return autoDetectOpenBao();
}

/**
 * Try to detect OpenBao from a deployed service instance.
 * Looks for a running service with catalogSlug 'openbao' and extracts
 * the API address and root token from its outputs/credentials.
 *
 * Tries internal IP first, then falls back to public domain URL with
 * CF Access service token if configured.
 */
async function autoDetectOpenBao(): Promise<OpenBaoClient | null> {
  const service = await serviceRepository.findFirst({
    where: {
      catalogSlug: 'openbao',
      status: 'RUNNING',
    },
    select: {
      orgId: true,
      ipAddress: true,
      outputs: true,
      credentials: true,
    },
  });

  if (!service) return null;

  // Get root token from collected credentials
  if (!service.credentials) return null;

  let rootToken: string | undefined;
  try {
    const creds = JSON.parse(decrypt(service.credentials));
    const initOutput = creds.init_output;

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
  } catch {
    return null;
  }

  if (!rootToken) return null;

  // Load CF Access credentials if available
  const configService = getConfigService();
  const cfConfig = await configService.getConfig<{
    cfAccessClientId?: string;
    cfAccessClientSecret?: string;
  }>('secrets.cfaccess');

  // Build candidate URLs: internal first, then public domain
  const outputs = service.outputs as Record<string, any> | null;
  const internalUrl =
    outputs?.api_addr?.value ??
    outputs?.api_addr ??
    (service.ipAddress ? `http://${service.ipAddress}:8200` : null);

  const domain = await configService.getOrgDomain(service.orgId);
  const publicUrl = `https://openbao.${domain}`;

  const candidates: Array<{ url: string; cfAccess: boolean }> = [];
  if (internalUrl) candidates.push({ url: internalUrl, cfAccess: false });
  candidates.push({ url: publicUrl, cfAccess: true });

  for (const candidate of candidates) {
    const config: OpenBaoConfig = {
      url: candidate.url,
      token: rootToken,
      ...(candidate.cfAccess && cfConfig?.cfAccessClientId && cfConfig?.cfAccessClientSecret
        ? {
            cfAccessClientId: cfConfig.cfAccessClientId,
            cfAccessClientSecret: cfConfig.cfAccessClientSecret,
          }
        : {}),
    };

    const client = new OpenBaoClient(config);
    const health = await client.healthCheck();

    if (health.healthy) {
      try {
        const scopedToken = await client.ensureOrchestratorToken();
        if (scopedToken) {
          config.token = scopedToken;
          // Cache only the scoped token config, never the root token.
          await configService.setConfig('secrets.openbao', config, true);
          return new OpenBaoClient(config);
        }
      } catch {
        // F-P2-004: root token cannot be narrowed. Do not fall back to using
        // the root token; fail closed so the operator must provision a scoped
        // token manually.
        return null;
      }
      // If ensureOrchestratorToken returned null, the token was not root.
      // That should not happen here because auto-detection started from the
      // root token, but fail closed rather than silently using an unknown
      // token.
      return null;
    }
  }

  return null;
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
  effectiveConfig: Record<string, unknown>
): Record<string, string> {
  const secrets: Record<string, string> = {};

  for (const variable of definition.variables ?? []) {
    if (variable.type === 'password' && effectiveConfig[variable.name]) {
      secrets[variable.name] = String(effectiveConfig[variable.name]);
    }
  }

  return secrets;
}
