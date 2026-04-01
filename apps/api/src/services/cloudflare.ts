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

export class CloudflareClient {
  constructor(private token: string) {}

  private async request<T>(path: string, options?: RequestInit): Promise<T> {
    const res = await fetch(`${CF_API}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
        ...options?.headers,
      },
    });

    const data = await res.json() as { success: boolean; result: T; errors?: any[] };
    if (!data.success) {
      const msg = data.errors?.[0]?.message || `CF API error (${res.status})`;
      throw new Error(msg);
    }
    return data.result;
  }

  /** Verify the API token is valid and return associated user info. */
  async verify(): Promise<{ id: string; email: string }> {
    const res = await fetch(`${CF_API}/user/tokens/verify`, {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    const data = await res.json() as { success: boolean; result: any; errors?: any[] };
    if (!data.success) throw new Error('Invalid Cloudflare API token');

    // Get account info
    const user = await this.request<{ id: string; email: string }>('/user');
    return user;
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
      `/accounts/${accountId}/cfd_tunnel?per_page=50&is_deleted=false`,
    );
    return tunnels;
  }

  /** Get tunnel token (for cloudflared). */
  async getTunnelToken(accountId: string, tunnelId: string): Promise<string> {
    return this.request(`/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`);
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
    proxied = true,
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
  async createAccessServiceToken(
    accountId: string,
    name: string,
  ): Promise<CfAccessServiceToken> {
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
