import type { ProviderType } from '../generated/prisma/client.js';
import type {
  InfraProvider,
  ProviderCredentials,
  HetznerCredentials,
  NodeInfo,
  NodeStats,
  VMInfo,
  VMDetail,
  SnapshotInfo,
} from './types.js';

// =============================================================================
// Hetzner Cloud Provider
// =============================================================================

const HETZNER_API = 'https://api.hetzner.cloud/v1';

export class HetznerProvider implements InfraProvider {
  readonly type: ProviderType = 'HETZNER';

  private apiToken: string;

  constructor(credentials: ProviderCredentials) {
    const creds = credentials as HetznerCredentials;
    if (!creds.apiToken) {
      throw new Error('Hetzner provider requires apiToken');
    }
    this.apiToken = creds.apiToken;
  }

  disconnect(): void {
    // Stateless REST API — no cleanup needed
  }

  // ---------------------------------------------------------------------------
  // HTTP client
  // ---------------------------------------------------------------------------

  private async request<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await fetch(`${HETZNER_API}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Hetzner API error ${response.status}: ${body}`);
    }

    if (response.status === 204) return {} as T;
    return (await response.json()) as T;
  }

  // ---------------------------------------------------------------------------
  // Connection
  // ---------------------------------------------------------------------------

  async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      const data = await this.request<{ servers: HetznerServer[] }>('/servers?per_page=1');
      return {
        success: true,
        message: `Connected to Hetzner Cloud (${data.servers.length >= 0 ? 'OK' : 'error'})`,
      };
    } catch (err: any) {
      return { success: false, message: `Connection failed: ${err.message}` };
    }
  }

  // ---------------------------------------------------------------------------
  // Nodes — Hetzner datacenters serve as logical "nodes"
  // ---------------------------------------------------------------------------

  async listNodes(): Promise<NodeInfo[]> {
    const data = await this.request<{ datacenters: HetznerDC[] }>('/datacenters');

    return data.datacenters.map((dc) => ({
      id: String(dc.id),
      name: `${dc.name} (${dc.location.city})`,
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
    // Aggregate stats from all servers in this datacenter
    const data = await this.request<{ servers: HetznerServer[] }>('/servers?per_page=50');
    const servers = data.servers.filter((s) => String(s.datacenter.id) === nodeId);

    let totalCpu = 0;
    let totalMem = 0;
    let totalDisk = 0;

    for (const s of servers) {
      totalCpu += s.server_type.cores;
      totalMem += s.server_type.memory * 1024 * 1024 * 1024;
      totalDisk += s.server_type.disk * 1024 * 1024 * 1024;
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
  // VM management — Hetzner servers are the "VMs"
  // ---------------------------------------------------------------------------

  async listVMs(nodeId?: string): Promise<VMInfo[]> {
    let url = '/servers?per_page=50';
    const data = await this.request<{ servers: HetznerServer[] }>(url);

    let servers = data.servers;
    if (nodeId) {
      servers = servers.filter((s) => String(s.datacenter.id) === nodeId);
    }

    return servers.map(mapHetznerServer);
  }

  async getVM(vmId: string): Promise<VMDetail> {
    const data = await this.request<{ server: HetznerServer }>(`/servers/${vmId}`);
    const s = data.server;
    const base = mapHetznerServer(s);

    return {
      ...base,
      config: {
        cores: s.server_type.cores,
        memory: s.server_type.memory * 1024, // GB → MB
        networks: (s.public_net?.ipv4?.ip
          ? [
              {
                id: 'public-ipv4',
                ipAddress: s.public_net.ipv4.ip,
              },
            ]
          : []
        ).concat(
          (s.private_net || []).map((pn, i) => ({
            id: `private-${i}`,
            ipAddress: pn.ip,
          }))
        ),
        disks: [
          {
            id: 'root',
            storage: 'local',
            size: s.server_type.disk * 1024 * 1024 * 1024,
          },
        ],
        osType: s.image?.os_flavor,
      },
    };
  }

  async startVM(vmId: string): Promise<void> {
    const data = await this.request<{ action: HetznerAction }>(`/servers/${vmId}/actions/poweron`, {
      method: 'POST',
    });
    await this.waitForAction(data.action.id);
  }

  async stopVM(vmId: string): Promise<void> {
    const data = await this.request<{ action: HetznerAction }>(
      `/servers/${vmId}/actions/poweroff`,
      { method: 'POST' }
    );
    await this.waitForAction(data.action.id);
  }

  async rebootVM(vmId: string): Promise<void> {
    const data = await this.request<{ action: HetznerAction }>(`/servers/${vmId}/actions/reboot`, {
      method: 'POST',
    });
    await this.waitForAction(data.action.id);
  }

  async deleteVM(vmId: string): Promise<void> {
    await this.request(`/servers/${vmId}`, { method: 'DELETE' });
  }

  async updateVM(
    _vmId: string,
    _config: { cores?: number; memory?: number; diskSize?: number }
  ): Promise<void> {
    throw new Error('VM resource update not supported for this provider');
  }

  async getVMIP(vmId: string): Promise<string | null> {
    const data = await this.request<{ server: HetznerServer }>(`/servers/${vmId}`);
    return data.server.public_net?.ipv4?.ip || null;
  }

  // ---------------------------------------------------------------------------
  // Snapshots — Hetzner server snapshots via images API
  // ---------------------------------------------------------------------------

  async listSnapshots(vmId: string): Promise<SnapshotInfo[]> {
    const data = await this.request<{ images: HetznerImage[] }>(
      `/images?type=snapshot&sort=created:desc&per_page=50`
    );

    // Filter snapshots created from this server
    return data.images
      .filter((img) => img.created_from?.id === Number(vmId))
      .map((img) => ({
        id: String(img.id),
        name: img.description || `Snapshot ${img.id}`,
        description: img.description || undefined,
        createdAt: new Date(img.created),
      }));
  }

  async createSnapshot(vmId: string, name: string, description?: string): Promise<void> {
    const data = await this.request<{ action: HetznerAction }>(
      `/servers/${vmId}/actions/create_image`,
      {
        method: 'POST',
        body: JSON.stringify({
          type: 'snapshot',
          description: description || name,
        }),
      }
    );
    await this.waitForAction(data.action.id);
  }

  async restoreSnapshot(vmId: string, snapshotId: string): Promise<void> {
    const data = await this.request<{ action: HetznerAction }>(`/servers/${vmId}/actions/rebuild`, {
      method: 'POST',
      body: JSON.stringify({ image: Number(snapshotId) }),
    });
    await this.waitForAction(data.action.id);
  }

  async deleteSnapshot(_vmId: string, snapshotId: string): Promise<void> {
    await this.request(`/images/${snapshotId}`, { method: 'DELETE' });
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private async waitForAction(actionId: number, timeoutMs = 300_000): Promise<void> {
    const startTime = Date.now();
    const pollInterval = 3000;

    while (Date.now() - startTime < timeoutMs) {
      const data = await this.request<{ action: HetznerAction }>(`/actions/${actionId}`);

      if (data.action.status === 'success') return;
      if (data.action.status === 'error') {
        throw new Error(`Hetzner action failed: ${data.action.error?.message || 'unknown error'}`);
      }

      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }

    throw new Error(`Hetzner action ${actionId} timed out after ${timeoutMs}ms`);
  }
}

// =============================================================================
// Hetzner API types (minimal)
// =============================================================================

interface HetznerDC {
  id: number;
  name: string;
  location: { city: string; name: string };
}

interface HetznerServer {
  id: number;
  name: string;
  status: string;
  server_type: { cores: number; memory: number; disk: number; name: string };
  datacenter: { id: number; name: string };
  image: { os_flavor?: string } | null;
  public_net: {
    ipv4: { ip: string } | null;
    ipv6: { ip: string } | null;
  };
  private_net?: { ip: string }[];
  created: string;
}

interface HetznerAction {
  id: number;
  status: 'running' | 'success' | 'error';
  error?: { message: string };
}

interface HetznerImage {
  id: number;
  description: string | null;
  created: string;
  created_from: { id: number; name: string } | null;
}

// =============================================================================
// Mapping helpers
// =============================================================================

function mapHetznerStatus(status: string): VMInfo['status'] {
  switch (status) {
    case 'running':
      return 'running';
    case 'off':
      return 'stopped';
    case 'stopping':
    case 'starting':
    case 'migrating':
    case 'rebuilding':
      return 'unknown';
    default:
      return 'unknown';
  }
}

function mapHetznerServer(s: HetznerServer): VMInfo {
  return {
    id: String(s.id),
    name: s.name,
    type: 'vm',
    status: mapHetznerStatus(s.status),
    cpu: 0,
    cpus: s.server_type.cores,
    mem: 0,
    maxMem: s.server_type.memory * 1024 * 1024 * 1024,
    disk: 0,
    maxDisk: s.server_type.disk * 1024 * 1024 * 1024,
    uptime: 0,
    ipAddress: s.public_net?.ipv4?.ip || undefined,
  };
}
