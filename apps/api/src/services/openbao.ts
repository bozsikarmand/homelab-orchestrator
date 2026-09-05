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
        // A hung OpenBao must not stall the request handler or job worker
        // indefinitely (undici/fetch default = no timeout).
        signal: (options as any).signal ?? AbortSignal.timeout(10_000),
        dispatcher: new undici.Agent({
          connect: {
            rejectUnauthorized: !skipVerify,
            ...(ca ? { ca } : {}),
          },
        }),
      } as any) as unknown as Response;
    }
    return fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(10_000) });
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
# Config encryption (MFA secrets, SMTP pass, provider credentials) uses
# the transit config-encryption key — the scoped token needs access or
# every encrypted config write fails with 403.
path "transit/encrypt/config-encryption" {
  capabilities = ["update"]
}
path "transit/decrypt/config-encryption" {
  capabilities = ["update"]
}
path "transit/keys/config-encryption" {
  capabilities = ["read"]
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
    // request() prepends `${this.url}/v1/` — pass a path, not a full URL. A
    // full URL produced `${url}/v1/${url}/v1/transit/...`, which the ACL layer
    // (correctly) rejected with 403 permission denied.
    const result = await this.request<{ data: { ciphertext: string } }>(
      `transit/encrypt/${keyName}`,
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
      `transit/decrypt/${keyName}`,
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
