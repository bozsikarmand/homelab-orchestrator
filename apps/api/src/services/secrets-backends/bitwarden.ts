import type { SecretsBackend } from './types.js';

function toBackendName(key: string): string {
  return key.toLowerCase().replace(/_/g, '-');
}

export class BitwardenBackend implements SecretsBackend {
  readonly name = 'bitwarden';
  private baseUrl: string;
  private accessToken: string;
  private organizationId?: string;
  private projectId?: string;

  constructor() {
    this.baseUrl = (process.env.BWS_API_URL || 'https://api.bitwarden.com').replace(/\/+$/, '');
    this.accessToken = process.env.BWS_ACCESS_TOKEN || '';
    this.organizationId = process.env.BWS_ORGANIZATION_ID || '';
    this.projectId = process.env.BWS_PROJECT_ID || '';

    if (!this.accessToken) {
      console.error('Bitwarden backend: BWS_ACCESS_TOKEN is required');
    }
  }

  async get(key: string): Promise<string | null> {
    if (!this.accessToken) return null;
    const name = toBackendName(key);
    const params = new URLSearchParams();
    if (this.organizationId) {
      params.set('organizationId', this.organizationId);
    }
    if (this.projectId) {
      params.set('projectId', this.projectId);
    }
    params.set('search', name);

    const url = `${this.baseUrl}/api/v1/secrets?${params.toString()}`;
    const data = await this.request<{ data?: Array<{ key: string; value: string }> }>(url);
    const match = data?.data?.find((s) => s.key === name);
    return match?.value ?? null;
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
      console.error(
        `Bitwarden backend error (${url}): ${err instanceof Error ? err.message : err}`
      );
      return null;
    }
  }
}
