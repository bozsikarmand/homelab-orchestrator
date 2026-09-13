// Bitwarden Secrets Manager backend: REST API client.
import type {
  AgentCredentials,
  DatabaseRegistrationParams,
  DynamicCredential,
  InstallAgentParams,
  RotateTokenResult,
  SecretsManager,
  SecretsManagerCapabilities,
  SecretsManagerHealth,
} from './types.js';

interface BwsSecret {
  id: string;
  key: string;
  value: string;
}

interface BwsListResponse {
  data?: BwsSecret[];
}

export class BitwardenSecretsManager implements SecretsManager {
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

  private serviceKey(serviceSlug: string, instanceId: string, field: string): string {
    return `services/${serviceSlug}/${instanceId}/${field}`;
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
    instanceId: string,
    field: string
  ): Promise<BwsSecret | null> {
    const key = this.serviceKey(serviceSlug, instanceId, field);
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
    const params = new URLSearchParams();
    if (this.organizationId) params.set('organizationId', this.organizationId);
    if (this.projectId) params.set('projectId', this.projectId);
    params.set('search', `services/${serviceSlug}/${instanceId}/`);

    const data = await this.request<BwsListResponse>(
      `${this.baseUrl}/api/v1/secrets?${params.toString()}`
    );

    const prefix = `services/${serviceSlug}/${instanceId}/`;
    const matches = data?.data?.filter((s) => s.key.startsWith(prefix)) ?? [];
    if (matches.length === 0) return null;

    return matches.reduce<Record<string, string>>((acc, s) => {
      const field = s.key.slice(prefix.length);
      if (field) acc[field] = s.value;
      return acc;
    }, {});
  }

  async writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>
  ): Promise<void> {
    for (const [field, value] of Object.entries(secrets)) {
      const key = this.serviceKey(serviceSlug, instanceId, field);
      const existing = await this.findServiceSecret(serviceSlug, instanceId, field);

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
  }

  async deleteServiceSecrets(serviceSlug: string, instanceId: string): Promise<void> {
    const params = new URLSearchParams();
    if (this.organizationId) params.set('organizationId', this.organizationId);
    if (this.projectId) params.set('projectId', this.projectId);
    params.set('search', `services/${serviceSlug}/${instanceId}/`);

    const data = await this.request<BwsListResponse>(
      `${this.baseUrl}/api/v1/secrets?${params.toString()}`
    );

    const prefix = `services/${serviceSlug}/${instanceId}/`;
    const matches = data?.data?.filter((s) => s.key.startsWith(prefix)) ?? [];

    for (const secret of matches) {
      await this.request<unknown>(`${this.baseUrl}/api/v1/secrets/${secret.id}`, {
        method: 'DELETE',
      });
    }
  }

  async installAgent(params: InstallAgentParams): Promise<void> {
    await params.logger.warn(
      'Bitwarden Secrets Manager does not support on-VM agent templates — skipping agent install'
    );
  }

  async prepareAgentCredentials(
    _params: Pick<InstallAgentParams, 'serviceId' | 'vmRole' | 'vmIp'>
  ): Promise<AgentCredentials | null> {
    return null;
  }

  async cleanupAgent(_serviceId: string): Promise<void> {
    // Bitwarden has no per-service on-VM agent to clean up.
  }

  async registerDatabase(params: DatabaseRegistrationParams): Promise<void> {
    throw new Error(
      `Bitwarden Secrets Manager does not support dynamic database credentials (requested ${params.dbType})`
    );
  }

  async unregisterDatabase(_serviceId: string, _dbType?: 'oracle' | 'postgres'): Promise<void> {
    // Bitwarden has no dynamic database registrations.
  }

  async getDatabaseCredential(
    _serviceId: string,
    _role: string
  ): Promise<DynamicCredential | null> {
    return null;
  }

  async rotateToken(): Promise<RotateTokenResult> {
    throw new Error('Token rotation is not supported by Bitwarden Secrets Manager backend');
  }
}
