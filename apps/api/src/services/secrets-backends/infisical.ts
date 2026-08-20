import { readFileSync } from 'fs';
import type { SecretsBackend } from './types.js';

function readOptionalFile(path: string | undefined): Buffer | undefined {
  if (!path) return undefined;
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function toBackendName(key: string): string {
  return key.toLowerCase().replace(/_/g, '-');
}

export class InfisicalBackend implements SecretsBackend {
  readonly name = 'infisical';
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

    if (!this.token) {
      console.error('Infisical backend: INFISICAL_TOKEN is required');
    }
    if (!this.projectId) {
      console.error('Infisical backend: INFISICAL_PROJECT_ID is required');
    }
  }

  async get(key: string): Promise<string | null> {
    if (!this.token || !this.projectId) return null;
    const secretName = encodeURIComponent(toBackendName(key));
    const url = `${this.baseUrl}/api/v3/secrets/raw/${secretName}?workspaceId=${encodeURIComponent(
      this.projectId
    )}&environment=${encodeURIComponent(this.environment)}&secretPath=%2F`;

    const data = await this.request<{ secret?: { secretValue?: string } }>(url);
    return data?.secret?.secretValue ?? null;
  }

  private async request<T>(url: string, init: RequestInit = {}): Promise<T | null> {
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
        ...((init.headers as Record<string, string>) || {}),
      };
      let response: Response;
      if (this.caCertPath) {
        const undici = await import('undici');
        const ca = readOptionalFile(this.caCertPath);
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
      console.error(
        `Infisical backend error (${url}): ${err instanceof Error ? err.message : err}`
      );
      return null;
    }
  }
}
