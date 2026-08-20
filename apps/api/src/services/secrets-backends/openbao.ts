import { readFileSync } from 'fs';
import type { SecretsBackend } from './types.js';

function readSecretFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return undefined;
  }
}

export class OpenBaoBackend implements SecretsBackend {
  readonly name = 'openbao';
  private url: string;
  private caCertPath?: string;
  private skipVerify: boolean;
  private roleId?: string;
  private secretId?: string;
  private token?: string;

  constructor() {
    this.url = (process.env.OPENBAO_URL || 'https://127.0.0.1:8200').replace(/\/+$/, '');
    this.caCertPath = process.env.OPENBAO_CA_CERT_PATH;
    this.skipVerify = process.env.OPENBAO_TLS_SKIP_VERIFY === 'true';
    this.roleId = process.env.OPENBAO_ROLE_ID || readSecretFile('/run/secrets/openbao_role_id');
    this.secretId =
      process.env.OPENBAO_SECRET_ID || readSecretFile('/run/secrets/openbao_secret_id');
    this.token = process.env.OPENBAO_TOKEN;
  }

  async get(key: string): Promise<string | null> {
    const token = this.token || (await this.login());
    if (!token) {
      console.error('OpenBao backend: no token available');
      return null;
    }
    // Platform secrets are stored with lowercase snake_case keys in OpenBao KV.
    const storageKey = key.toLowerCase();
    const data = await this.request<{ data?: { data?: { value?: string } } }>(
      `${this.url}/v1/secret/data/orchestrator/platform/${storageKey}`,
      { headers: { 'X-Vault-Token': token } }
    );
    return data?.data?.data?.value ?? null;
  }

  private async login(): Promise<string | null> {
    if (!this.roleId || !this.secretId) return null;
    const data = await this.request<{ auth?: { client_token?: string } }>(
      `${this.url}/v1/auth/approle/login`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role_id: this.roleId, secret_id: this.secretId }),
      }
    );
    return data?.auth?.client_token ?? null;
  }

  private async request<T>(url: string, init: RequestInit = {}): Promise<T | null> {
    try {
      let response: Response;
      if (this.caCertPath || this.skipVerify) {
        const undici = await import('undici');
        const ca = this.caCertPath ? readFileSync(this.caCertPath) : undefined;
        const dispatcher = new undici.Agent({
          connect: { ca, rejectUnauthorized: !this.skipVerify },
        });
        response = (await undici.fetch(url, { ...init, dispatcher } as any)) as unknown as Response;
      } else {
        response = await fetch(url, init);
      }
      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`OpenBao HTTP ${response.status}: ${await response.text()}`);
      }
      return (await response.json()) as T;
    } catch (err) {
      console.error(`OpenBao backend error (${url}): ${err instanceof Error ? err.message : err}`);
      return null;
    }
  }
}
