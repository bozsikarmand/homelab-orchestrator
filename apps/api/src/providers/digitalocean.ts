import type { ProviderType } from '../generated/prisma/client.js';
import type {
  InfraProvider,
  ProviderCredentials,
  DigitalOceanCredentials,
  NodeInfo,
  NodeStats,
  VMInfo,
  VMDetail,
  SnapshotInfo,
} from './types.js';

// =============================================================================
// DigitalOcean Provider
// =============================================================================

const DO_API = 'https://api.digitalocean.com/v2';

export class DigitalOceanProvider implements InfraProvider {
  readonly type: ProviderType = 'DIGITALOCEAN';

  private apiToken: string;

  constructor(credentials: ProviderCredentials) {
    const creds = credentials as DigitalOceanCredentials;
    if (!creds.apiToken) {
      throw new Error('DigitalOcean provider requires apiToken');
    }
    this.apiToken = creds.apiToken;
  }

  disconnect(): void {
    // Stateless REST API — no cleanup needed
  }

  // ---------------------------------------------------------------------------
  // HTTP client
  // ---------------------------------------------------------------------------

  private async request<T = any>(
    path: string,
    options: RequestInit = {},
  ): Promise<T> {
    const response = await fetch(`${DO_API}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`DigitalOcean API error ${response.status}: ${body}`);
    }

    if (response.status === 204) return {} as T;
    return (await response.json()) as T;
  }

  // ---------------------------------------------------------------------------
  // Connection
  // ---------------------------------------------------------------------------

  async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      const data = await this.request<{ account: { email: string; status: string } }>('/account');
      return {
        success: true,
        message: `Connected to DigitalOcean (${data.account.email}, status: ${data.account.status})`,
      };
    } catch (err: any) {
      return { success: false, message: `Connection failed: ${err.message}` };
    }
  }

  // ---------------------------------------------------------------------------
  // Nodes — DigitalOcean regions serve as logical "nodes"
  // ---------------------------------------------------------------------------

  async listNodes(): Promise<NodeInfo[]> {
    const data = await this.request<{ regions: DORegion[] }>('/regions');

    return data.regions
      .filter((r) => r.available)
      .map((r) => ({
        id: r.slug,
        name: r.name,
        status: 'online' as const,
        cpu: 0,
        maxCpu: 0,
        mem: 0,
        maxMem: 0,
        disk: 0,
        maxDisk: 0,
        uptime: 0,
      }));
  }

  async getNodeStats(nodeId: string): Promise<NodeStats> {
    // Aggregate from droplets in this region
    const data = await this.request<{ droplets: DODroplet[] }>('/droplets?per_page=200');
    const droplets = data.droplets.filter((d) => d.region.slug === nodeId);

    let totalCpu = 0;
    let totalMem = 0;
    let totalDisk = 0;

    for (const d of droplets) {
      totalCpu += d.vcpus;
      totalMem += d.memory * 1024 * 1024; // MB → bytes
      totalDisk += d.disk * 1024 * 1024 * 1024; // GB → bytes
    }

    return {
      cpu: 0,
      maxCpu: totalCpu,
      mem: 0,
      maxMem: totalMem,
      disk: 0,
      maxDisk: totalDisk,
      uptime: 0,
    };
  }

  // ---------------------------------------------------------------------------
  // VM management — DigitalOcean droplets are the "VMs"
  // ---------------------------------------------------------------------------

  async listVMs(nodeId?: string): Promise<VMInfo[]> {
    const data = await this.request<{ droplets: DODroplet[] }>('/droplets?per_page=200');

    let droplets = data.droplets;
    if (nodeId) {
      droplets = droplets.filter((d) => d.region.slug === nodeId);
    }

    return droplets.map(mapDroplet);
  }

  async getVM(vmId: string): Promise<VMDetail> {
    const data = await this.request<{ droplet: DODroplet }>(`/droplets/${vmId}`);
    const d = data.droplet;
    const base = mapDroplet(d);

    const publicIpv4 = d.networks.v4.find((n) => n.type === 'public');
    const privateIpv4 = d.networks.v4.find((n) => n.type === 'private');

    return {
      ...base,
      config: {
        cores: d.vcpus,
        memory: d.memory, // already MB
        networks: [
          ...(publicIpv4
            ? [{ id: 'public-ipv4', ipAddress: publicIpv4.ip_address }]
            : []),
          ...(privateIpv4
            ? [{ id: 'private-ipv4', ipAddress: privateIpv4.ip_address }]
            : []),
        ],
        disks: [{
          id: 'root',
          storage: 'local',
          size: d.disk * 1024 * 1024 * 1024,
        }],
        osType: d.image?.distribution,
      },
    };
  }

  async startVM(vmId: string): Promise<void> {
    const data = await this.request<{ action: DOAction }>(
      `/droplets/${vmId}/actions`,
      { method: 'POST', body: JSON.stringify({ type: 'power_on' }) },
    );
    await this.waitForAction(data.action.id);
  }

  async stopVM(vmId: string): Promise<void> {
    const data = await this.request<{ action: DOAction }>(
      `/droplets/${vmId}/actions`,
      { method: 'POST', body: JSON.stringify({ type: 'power_off' }) },
    );
    await this.waitForAction(data.action.id);
  }

  async rebootVM(vmId: string): Promise<void> {
    const data = await this.request<{ action: DOAction }>(
      `/droplets/${vmId}/actions`,
      { method: 'POST', body: JSON.stringify({ type: 'reboot' }) },
    );
    await this.waitForAction(data.action.id);
  }

  async deleteVM(vmId: string): Promise<void> {
    await this.request(`/droplets/${vmId}`, { method: 'DELETE' });
  }

  async updateVM(_vmId: string, _config: { cores?: number; memory?: number; diskSize?: number }): Promise<void> {
    throw new Error("VM resource update not supported for this provider");
  }

  async getVMIP(vmId: string): Promise<string | null> {
    const data = await this.request<{ droplet: DODroplet }>(`/droplets/${vmId}`);
    const publicIp = data.droplet.networks.v4.find((n) => n.type === 'public');
    return publicIp?.ip_address || null;
  }

  // ---------------------------------------------------------------------------
  // Snapshots
  // ---------------------------------------------------------------------------

  async listSnapshots(vmId: string): Promise<SnapshotInfo[]> {
    const data = await this.request<{ snapshots: DOSnapshot[] }>(
      `/droplets/${vmId}/snapshots?per_page=50`,
    );

    return data.snapshots.map((snap) => ({
      id: String(snap.id),
      name: snap.name,
      createdAt: new Date(snap.created_at),
    }));
  }

  async createSnapshot(vmId: string, name: string): Promise<void> {
    const data = await this.request<{ action: DOAction }>(
      `/droplets/${vmId}/actions`,
      { method: 'POST', body: JSON.stringify({ type: 'snapshot', name }) },
    );
    await this.waitForAction(data.action.id);
  }

  async restoreSnapshot(vmId: string, snapshotId: string): Promise<void> {
    const data = await this.request<{ action: DOAction }>(
      `/droplets/${vmId}/actions`,
      {
        method: 'POST',
        body: JSON.stringify({ type: 'restore', image: Number(snapshotId) }),
      },
    );
    await this.waitForAction(data.action.id);
  }

  async deleteSnapshot(_vmId: string, snapshotId: string): Promise<void> {
    await this.request(`/snapshots/${snapshotId}`, { method: 'DELETE' });
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private async waitForAction(actionId: number, timeoutMs = 300_000): Promise<void> {
    const startTime = Date.now();
    const pollInterval = 5000;

    while (Date.now() - startTime < timeoutMs) {
      const data = await this.request<{ action: DOAction }>(`/actions/${actionId}`);

      if (data.action.status === 'completed') return;
      if (data.action.status === 'errored') {
        throw new Error(`DigitalOcean action ${actionId} failed`);
      }

      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }

    throw new Error(`DigitalOcean action ${actionId} timed out after ${timeoutMs}ms`);
  }
}

// =============================================================================
// DigitalOcean API types (minimal)
// =============================================================================

interface DORegion {
  slug: string;
  name: string;
  available: boolean;
}

interface DODroplet {
  id: number;
  name: string;
  status: string;
  vcpus: number;
  memory: number;      // MB
  disk: number;        // GB
  region: { slug: string; name: string };
  image: { distribution?: string; name?: string } | null;
  networks: {
    v4: { ip_address: string; type: 'public' | 'private' }[];
    v6: { ip_address: string; type: 'public' | 'private' }[];
  };
  created_at: string;
}

interface DOAction {
  id: number;
  status: 'in-progress' | 'completed' | 'errored';
}

interface DOSnapshot {
  id: number;
  name: string;
  created_at: string;
}

// =============================================================================
// Mapping helpers
// =============================================================================

function mapDropletStatus(status: string): VMInfo['status'] {
  switch (status) {
    case 'active': return 'running';
    case 'off': return 'stopped';
    case 'new':
    case 'archive':
      return 'unknown';
    default: return 'unknown';
  }
}

function mapDroplet(d: DODroplet): VMInfo {
  const publicIp = d.networks.v4.find((n) => n.type === 'public');

  return {
    id: String(d.id),
    name: d.name,
    type: 'vm',
    status: mapDropletStatus(d.status),
    cpu: 0,
    cpus: d.vcpus,
    mem: 0,
    maxMem: d.memory * 1024 * 1024, // MB → bytes
    disk: 0,
    maxDisk: d.disk * 1024 * 1024 * 1024, // GB → bytes
    uptime: 0,
    ipAddress: publicIp?.ip_address,
  };
}
