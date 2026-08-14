import { logger } from '../lib/logger.js';
import { getConfigService } from './config.js';
/**
 * Cloudflare API client.
 *
 * Uses a user-provided API token (stored encrypted in SystemConfig)
 * to manage tunnels, DNS records, and Access service tokens.
 */

const CF_API = 'https://api.cloudflare.com/client/v4';

export interface CfZone {
  id: string;
  name: string;
  status: string;
}

export interface CfTunnel {
  id: string;
  name: string;
  status: string;
  created_at: string;
}

export interface CfDnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied: boolean;
}

export interface CfAccessServiceToken {
  id: string;
  name: string;
  client_id: string;
  client_secret?: string; // only returned on creation
}

export interface CfIngressRule {
  hostname?: string;
  service: string;
  path?: string;
  originRequest?: Record<string, unknown>;
}

export interface CfTunnelConfig {
  ingress: CfIngressRule[];
}

export interface CloudflareConfig {
  accountId?: string;
  accountName?: string;
  zoneId?: string;
  zoneName?: string;
  tunnelId?: string;
  tunnelName?: string;
  accessTokenId?: string;
  accessTokenName?: string;
  accessClientId?: string;
}

/** SystemConfig key for an org-scoped Cloudflare API token. */
export function getCloudflareTokenKey(orgId: string): string {
  return `cloudflare.apiToken.${orgId}`;
}

/** SystemConfig key for an org-scoped Cloudflare config (non-secret). */
export function getCloudflareConfigKey(orgId: string): string {
  return `cloudflare.config.${orgId}`;
}

/** Read an org-scoped Cloudflare API token, falling back to the legacy global key. */
export async function getCloudflareTokenForOrg(orgId: string): Promise<string | null> {
  const configService = getConfigService();
  const token = await configService.getConfig<string>(getCloudflareTokenKey(orgId));
  if (token) return token;
  return configService.getConfig<string>('cloudflare.apiToken');
}

/** Read an org-scoped Cloudflare config, falling back to the legacy global config. */
export async function getCloudflareConfigForOrg(
  orgId: string
): Promise<CloudflareConfig | null> {
  const configService = getConfigService();
  const config = await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId));
  if (config) return config;
  return configService.getConfig<CloudflareConfig>('cloudflare.config');
}

export class CloudflareClient {
  constructor(private token: string) {
    this.token = token.trim();
  }

  private async request<T>(path: string, options?: RequestInit): Promise<T> {
    const res = await fetch(`${CF_API}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
        ...options?.headers,
      },
    });

    const data = (await res.json()) as {
      success: boolean;
      result: T;
      errors?: Array<{ message: string }>;
    };
    if (!data.success) {
      const msg = data.errors?.[0]?.message || `CF API error (${res.status})`;
      throw new Error(msg);
    }
    return data.result;
  }

  /** Verify the API token is valid. */
  async verify(): Promise<{ id: string; status: string }> {
    const res = await fetch(`${CF_API}/user/tokens/verify`, {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    const data = (await res.json()) as {
      success: boolean;
      result: { id: string; status: string };
      errors?: Array<{ message: string }>;
      messages?: Array<{ message: string }>;
    };
    if (!data.success) {
      const msg = data.errors?.[0]?.message || `CF verify failed (${res.status})`;
      logger.error('CF verify response:', JSON.stringify(data));
      throw new Error(msg);
    }
    return { id: data.result.id, status: data.result.status };
  }

  /** List accounts the token has access to. */
  async listAccounts(): Promise<Array<{ id: string; name: string }>> {
    return this.request('/accounts?per_page=50');
  }

  /** List DNS zones. */
  async listZones(): Promise<CfZone[]> {
    return this.request('/zones?per_page=50&status=active');
  }

  /** List tunnels for an account. */
  async listTunnels(accountId: string): Promise<CfTunnel[]> {
    const tunnels = await this.request<CfTunnel[]>(
      `/accounts/${accountId}/cfd_tunnel?per_page=50&is_deleted=false`
    );
    return tunnels;
  }

  /** Get tunnel token (for cloudflared). */
  async getTunnelToken(accountId: string, tunnelId: string): Promise<string> {
    return this.request(`/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`);
  }

  /** Get tunnel configuration (ingress rules). */
  async getTunnelConfig(accountId: string, tunnelId: string): Promise<CfTunnelConfig> {
    const result = await this.request<{ config: CfTunnelConfig }>(
      `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`
    );
    return result.config;
  }

  /** Update tunnel configuration (ingress rules). */
  async updateTunnelConfig(
    accountId: string,
    tunnelId: string,
    config: CfTunnelConfig
  ): Promise<void> {
    await this.request(`/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, {
      method: 'PUT',
      body: JSON.stringify({ config }),
    });
  }

  /**
   * Add an ingress rule to the tunnel config.
   * Inserts before the catch-all rule (last rule with no hostname).
   * Skips if a rule for this hostname already exists.
   */
  async addIngressRule(
    accountId: string,
    tunnelId: string,
    hostname: string,
    service: string
  ): Promise<boolean> {
    const config = await this.getTunnelConfig(accountId, tunnelId);
    const ingress = config.ingress || [];

    // Skip if already exists
    if (ingress.some((r) => r.hostname === hostname)) return false;

    // Insert before catch-all (last rule without hostname)
    const catchAllIndex = ingress.findIndex((r) => !r.hostname);
    const newRule: CfIngressRule = { hostname, service };

    if (catchAllIndex >= 0) {
      ingress.splice(catchAllIndex, 0, newRule);
    } else {
      // No catch-all, append rule + add default catch-all
      ingress.push(newRule);
      ingress.push({ service: 'http_status:404' });
    }

    await this.updateTunnelConfig(accountId, tunnelId, { ingress });
    return true;
  }

  /** Remove an ingress rule by hostname. */
  async removeIngressRule(accountId: string, tunnelId: string, hostname: string): Promise<boolean> {
    const config = await this.getTunnelConfig(accountId, tunnelId);
    const ingress = config.ingress || [];
    const filtered = ingress.filter((r) => r.hostname !== hostname);
    if (filtered.length === ingress.length) return false;
    await this.updateTunnelConfig(accountId, tunnelId, { ingress: filtered });
    return true;
  }

  /** List DNS records for a zone. */
  async listDnsRecords(zoneId: string, type?: string): Promise<CfDnsRecord[]> {
    const typeFilter = type ? `&type=${type}` : '';
    return this.request(`/zones/${zoneId}/dns_records?per_page=100${typeFilter}`);
  }

  /** Create a CNAME DNS record pointing to the tunnel. */
  async createCnameDnsRecord(
    zoneId: string,
    name: string,
    tunnelId: string,
    proxied = true
  ): Promise<CfDnsRecord> {
    return this.request(`/zones/${zoneId}/dns_records`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'CNAME',
        name,
        content: `${tunnelId}.cfargotunnel.com`,
        proxied,
        comment: 'Managed by Homelab Orchestrator',
      }),
    });
  }

  /** Delete a DNS record. */
  async deleteDnsRecord(zoneId: string, recordId: string): Promise<void> {
    await this.request(`/zones/${zoneId}/dns_records/${recordId}`, {
      method: 'DELETE',
    });
  }

  /** Create an Access service token for machine-to-machine auth. */
  async createAccessServiceToken(accountId: string, name: string): Promise<CfAccessServiceToken> {
    return this.request(`/accounts/${accountId}/access/service_tokens`, {
      method: 'POST',
      body: JSON.stringify({ name, duration: '8760h' }), // 1 year
    });
  }

  /** List Access service tokens. */
  async listAccessServiceTokens(accountId: string): Promise<CfAccessServiceToken[]> {
    return this.request(`/accounts/${accountId}/access/service_tokens`);
  }
}
