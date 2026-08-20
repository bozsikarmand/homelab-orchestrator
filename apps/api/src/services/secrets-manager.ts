import { readFileSync } from 'fs';
import type { OpenBaoClient } from './openbao.js';

/**
 * Generic secrets manager abstraction for service-level secrets.
 *
 * The concrete backend is selected via the SECRETS_BACKEND environment variable
 * (openbao, infisical, bitwarden). When the variable is not set, openbao is
 * used for backwards compatibility.
 */

export interface SecretsManagerHealth {
  healthy: boolean;
}

export interface SecretsManagerCapabilities {
  /** Supports dynamic database credentials (e.g. OpenBao Database Engine). */
  databaseEngine: boolean;
  /** Supports installing an on-VM agent that renders secret templates to files. */
  agentTemplates: boolean;
  /** Supports a managed encryption service for SystemConfig values. */
  transitEncryption: boolean;
  /** Supports creation/revocation of service or root tokens. */
  tokenRotation: boolean;
}

export interface SecretsManager {
  readonly backend: string;
  readonly capabilities: SecretsManagerCapabilities;
  healthCheck(): Promise<SecretsManagerHealth>;
  readServiceSecrets(
    serviceSlug: string,
    instanceId: string
  ): Promise<Record<string, string> | null>;
  writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>
  ): Promise<void>;
  deleteServiceSecrets(serviceSlug: string, instanceId: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// OpenBao backend
// ---------------------------------------------------------------------------

class OpenBaoSecretsManager implements SecretsManager {
  readonly backend = 'openbao';
  readonly capabilities: SecretsManagerCapabilities = {
    databaseEngine: true,
    agentTemplates: true,
    transitEncryption: true,
    tokenRotation: true,
  };
  constructor(private client: OpenBaoClient) {}

  healthCheck(): Promise<SecretsManagerHealth> {
    return this.client.healthCheck();
  }

  readServiceSecrets(
    serviceSlug: string,
    instanceId: string
  ): Promise<Record<string, string> | null> {
    return this.client.readServiceSecrets(serviceSlug, instanceId);
  }

  writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>
  ): Promise<void> {
    return this.client.writeServiceSecrets(serviceSlug, instanceId, secrets);
  }

  deleteServiceSecrets(serviceSlug: string, instanceId: string): Promise<void> {
    return this.client.deleteServiceSecrets(serviceSlug, instanceId);
  }
}

// ---------------------------------------------------------------------------
// Infisical backend
// ---------------------------------------------------------------------------

interface InfisicalSecret {
  secretKey: string;
  secretValue: string;
}

interface InfisicalListResponse {
  secrets?: InfisicalSecret[];
}

class InfisicalSecretsManager implements SecretsManager {
  readonly backend = 'infisical';
  readonly capabilities: SecretsManagerCapabilities = {
    databaseEngine: false,
    agentTemplates: false,
    transitEncryption: false,
    tokenRotation: false,
  };
  private baseUrl: string;
  private token: string;
  private projectId: string;
  private environment: string;
  private caCertPath?: string;

  constructor() {
    this.baseUrl = (process.env.INFISICAL_API_URL || 'https://app.infisical.com').replace(
      /\/+$/,
      ''
    );
    this.token = process.env.INFISICAL_TOKEN || '';
    this.projectId = process.env.INFISICAL_PROJECT_ID || '';
    this.environment = process.env.INFISICAL_ENVIRONMENT || 'prod';
    this.caCertPath = process.env.INFISICAL_CA_CERT_PATH;

    if (!this.token) throw new Error('INFISICAL_TOKEN is required');
    if (!this.projectId) throw new Error('INFISICAL_PROJECT_ID is required');
  }

  async healthCheck(): Promise<SecretsManagerHealth> {
    const url =
      `${this.baseUrl}/api/v3/secrets?` +
      `workspaceId=${encodeURIComponent(this.projectId)}` +
      `&environment=${encodeURIComponent(this.environment)}` +
      `&secretPath=%2F` +
      `&limit=1`;
    try {
      const data = await this.request<InfisicalListResponse>(url);
      return { healthy: data !== null };
    } catch {
      return { healthy: false };
    }
  }

  private servicePath(serviceSlug: string, instanceId: string): string {
    return `/services/${serviceSlug}/${instanceId}`;
  }

  private async request<T>(url: string, init: RequestInit = {}): Promise<T | null> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      'Content-Type': 'application/json',
      ...((init.headers as Record<string, string>) || {}),
    };

    try {
      let response: Response;
      if (this.caCertPath) {
        const undici = await import('undici');
        const ca = readFileSync(this.caCertPath);
        const dispatcher = new undici.Agent({ connect: { ca, rejectUnauthorized: true } });
        response = (await undici.fetch(url, {
          ...init,
          headers,
          dispatcher,
        } as any)) as unknown as Response;
      } else {
        response = await fetch(url, { ...init, headers });
      }
      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`Infisical HTTP ${response.status}: ${await response.text()}`);
      }
      return (await response.json()) as T;
    } catch (err) {
      throw new Error(
        `Infisical request failed (${url}): ${err instanceof Error ? err.message : err}`
      );
    }
  }

  async readServiceSecrets(
    serviceSlug: string,
    instanceId: string
  ): Promise<Record<string, string> | null> {
    const secretPath = this.servicePath(serviceSlug, instanceId);
    const url =
      `${this.baseUrl}/api/v3/secrets?` +
      `workspaceId=${encodeURIComponent(this.projectId)}` +
      `&environment=${encodeURIComponent(this.environment)}` +
      `&secretPath=${encodeURIComponent(secretPath)}`;

    const data = await this.request<InfisicalListResponse>(url);
    if (!data?.secrets?.length) return null;

    return data.secrets.reduce<Record<string, string>>((acc, s) => {
      acc[s.secretKey] = s.secretValue;
      return acc;
    }, {});
  }

  async writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>
  ): Promise<void> {
    const secretPath = this.servicePath(serviceSlug, instanceId);

    for (const [key, value] of Object.entries(secrets)) {
      const name = encodeURIComponent(key);
      const existing = await this.request<{ secret?: InfisicalSecret }>(
        `${this.baseUrl}/api/v3/secrets/raw/${name}?` +
          `workspaceId=${encodeURIComponent(this.projectId)}` +
          `&environment=${encodeURIComponent(this.environment)}` +
          `&secretPath=${encodeURIComponent(secretPath)}`
      );

      const body = JSON.stringify({
        workspaceId: this.projectId,
        environment: this.environment,
        secretPath,
        secretName: key,
        secretValue: value,
      });

      if (existing?.secret) {
        await this.request<{ secret?: InfisicalSecret }>(
          `${this.baseUrl}/api/v3/secrets/raw/${name}`,
          { method: 'PATCH', body }
        );
      } else {
        await this.request<{ secret?: InfisicalSecret }>(`${this.baseUrl}/api/v3/secrets/raw`, {
          method: 'POST',
          body,
        });
      }
    }
  }

  async deleteServiceSecrets(serviceSlug: string, instanceId: string): Promise<void> {
    const secretPath = this.servicePath(serviceSlug, instanceId);
    const existing = await this.readServiceSecrets(serviceSlug, instanceId);
    if (!existing) return;

    for (const key of Object.keys(existing)) {
      const name = encodeURIComponent(key);
      await this.request<unknown>(
        `${this.baseUrl}/api/v3/secrets/raw/${name}?` +
          `workspaceId=${encodeURIComponent(this.projectId)}` +
          `&environment=${encodeURIComponent(this.environment)}` +
          `&secretPath=${encodeURIComponent(secretPath)}`,
        { method: 'DELETE' }
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Bitwarden Secrets Manager backend
// ---------------------------------------------------------------------------

interface BwsSecret {
  id: string;
  key: string;
  value: string;
}

interface BwsListResponse {
  data?: BwsSecret[];
}

class BitwardenSecretsManager implements SecretsManager {
  readonly backend = 'bitwarden';
  readonly capabilities: SecretsManagerCapabilities = {
    databaseEngine: false,
    agentTemplates: false,
    transitEncryption: false,
    tokenRotation: false,
  };
  private baseUrl: string;
  private accessToken: string;
  private organizationId?: string;
  private projectId?: string;

  constructor() {
    this.baseUrl = (process.env.BWS_API_URL || 'https://api.bitwarden.com').replace(/\/+$/, '');
    this.accessToken = process.env.BWS_ACCESS_TOKEN || '';
    this.organizationId = process.env.BWS_ORGANIZATION_ID || '';
    this.projectId = process.env.BWS_PROJECT_ID || '';

    if (!this.accessToken) throw new Error('BWS_ACCESS_TOKEN is required');
  }

  async healthCheck(): Promise<SecretsManagerHealth> {
    try {
      const params = new URLSearchParams();
      if (this.organizationId) params.set('organizationId', this.organizationId);
      if (this.projectId) params.set('projectId', this.projectId);
      params.set('limit', '1');
      const url = `${this.baseUrl}/api/v1/secrets?${params.toString()}`;
      const data = await this.request<BwsListResponse>(url);
      return { healthy: data !== null };
    } catch {
      return { healthy: false };
    }
  }

  private serviceKey(serviceSlug: string, instanceId: string): string {
    return `services/${serviceSlug}/${instanceId}`;
  }

  private async request<T>(url: string, init: RequestInit = {}): Promise<T | null> {
    try {
      const response = await fetch(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
          ...((init.headers as Record<string, string>) || {}),
        },
      });
      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`Bitwarden HTTP ${response.status}: ${await response.text()}`);
      }
      return (await response.json()) as T;
    } catch (err) {
      throw new Error(
        `Bitwarden request failed (${url}): ${err instanceof Error ? err.message : err}`
      );
    }
  }

  private async findServiceSecret(
    serviceSlug: string,
    instanceId: string
  ): Promise<BwsSecret | null> {
    const key = this.serviceKey(serviceSlug, instanceId);
    const params = new URLSearchParams();
    if (this.organizationId) params.set('organizationId', this.organizationId);
    if (this.projectId) params.set('projectId', this.projectId);
    params.set('search', key);

    const data = await this.request<BwsListResponse>(
      `${this.baseUrl}/api/v1/secrets?${params.toString()}`
    );
    return data?.data?.find((s) => s.key === key) ?? null;
  }

  async readServiceSecrets(
    serviceSlug: string,
    instanceId: string
  ): Promise<Record<string, string> | null> {
    const secret = await this.findServiceSecret(serviceSlug, instanceId);
    if (!secret?.value) return null;
    try {
      return JSON.parse(secret.value) as Record<string, string>;
    } catch {
      return null;
    }
  }

  async writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>
  ): Promise<void> {
    const key = this.serviceKey(serviceSlug, instanceId);
    const value = JSON.stringify(secrets);
    const existing = await this.findServiceSecret(serviceSlug, instanceId);

    const body = JSON.stringify({
      key,
      value,
      note: 'homelab-orchestrator service secrets',
      projectIds: this.projectId ? [this.projectId] : [],
      organizationId: this.organizationId,
    });

    if (existing) {
      await this.request<unknown>(`${this.baseUrl}/api/v1/secrets/${existing.id}`, {
        method: 'PUT',
        body,
      });
    } else {
      await this.request<unknown>(`${this.baseUrl}/api/v1/secrets`, { method: 'POST', body });
    }
  }

  async deleteServiceSecrets(serviceSlug: string, instanceId: string): Promise<void> {
    const existing = await this.findServiceSecret(serviceSlug, instanceId);
    if (!existing) return;
    await this.request<unknown>(`${this.baseUrl}/api/v1/secrets/${existing.id}`, {
      method: 'DELETE',
    });
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export async function getSecretsManager(): Promise<SecretsManager | null> {
  const backend = (process.env.SECRETS_BACKEND || 'openbao').toLowerCase();

  switch (backend) {
    case 'openbao': {
      const { getOpenBaoClient } = await import('./openbao.js');
      const client = await getOpenBaoClient();
      if (!client) return null;
      return new OpenBaoSecretsManager(client);
    }
    case 'infisical': {
      return new InfisicalSecretsManager();
    }
    case 'bitwarden': {
      return new BitwardenSecretsManager();
    }
    default: {
      const { getOpenBaoClient } = await import('./openbao.js');
      const client = await getOpenBaoClient();
      if (!client) return null;
      return new OpenBaoSecretsManager(client);
    }
  }
}
