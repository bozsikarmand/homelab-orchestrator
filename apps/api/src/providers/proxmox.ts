import type { ProviderType } from '../generated/prisma/client.js';
import type {
  InfraProvider,
  ProviderCredentials,
  ProxmoxCredentials,
  NodeInfo,
  NodeStats,
  VMInfo,
  VMDetail,
  NetworkInfo,
  DiskInfo,
  SnapshotInfo,
} from './types.js';

// =============================================================================
// Proxmox VE Provider
// =============================================================================

export class ProxmoxProvider implements InfraProvider {
  readonly type: ProviderType = 'PROXMOX';

  private endpoint: string;
  private tokenId: string;
  private tokenSecret: string;
  private defaultNode?: string;
  private insecureTls: boolean;

  constructor(credentials: ProviderCredentials) {
    const creds = credentials as ProxmoxCredentials;
    if (!creds.endpoint) {
      throw new Error('Proxmox provider requires endpoint');
    }

    this.endpoint = creds.endpoint.replace(/\/+$/, '');
    this.defaultNode = creds.defaultNode;

    // Support both formats:
    // 1. Separate tokenId + tokenSecret fields (from setup UI)
    // 2. Combined apiToken = "user@realm!tokenid=secret"
    if (creds.tokenId && creds.tokenSecret) {
      this.tokenId = creds.tokenId;
      this.tokenSecret = creds.tokenSecret;
    } else if (creds.apiToken) {
      const eqIndex = creds.apiToken.indexOf('=');
      if (eqIndex === -1) {
        throw new Error('Invalid Proxmox API token format. Expected: user@realm!tokenid=secret');
      }
      this.tokenId = creds.apiToken.substring(0, eqIndex);
      this.tokenSecret = creds.apiToken.substring(eqIndex + 1);
    } else {
      throw new Error('Proxmox provider requires tokenId + tokenSecret or apiToken');
    }

    // F-P2-005: insecure TLS is only allowed in non-production environments.
    this.insecureTls = process.env.NODE_ENV !== 'production' && creds.insecureTls === true;
  }

  disconnect(): void {
    // Proxmox uses stateless API tokens — no cleanup needed
  }

  // ---------------------------------------------------------------------------
  // HTTP client
  // ---------------------------------------------------------------------------

  private async request<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
    const url = `${this.endpoint}/api2/json${path}`;

    const headers: Record<string, string> = {
      Authorization: `PVEAPIToken=${this.tokenId}=${this.tokenSecret}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...((options.headers as Record<string, string>) || {}),
    };

    let response: Response;

    if (this.insecureTls) {
      // Use undici's own fetch with per-request TLS bypass (does NOT affect global fetch)
      const undici = await import('undici');
      response = (await undici.fetch(url, {
        ...(options as any),
        headers,
        dispatcher: new undici.Agent({ connect: { rejectUnauthorized: false } }),
      } as any)) as unknown as Response;
    } else {
      response = await fetch(url, { ...options, headers });
    }

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Proxmox API error ${response.status}: ${body}`);
    }

    const json = (await response.json()) as { data: T };
    return json.data;
  }

  // ---------------------------------------------------------------------------
  // Connection
  // ---------------------------------------------------------------------------

  async testConnection(): Promise<{
    success: boolean;
    message: string;
    nodes?: string[];
    nodeCount?: number;
    error?: string;
  }> {
    try {
      const nodes = await this.request<PveNode[]>('/nodes');
      const nodeNames = nodes.map((n) => n.node);
      return {
        success: true,
        message: `PROXMOX_CONNECTED`,
        nodes: nodeNames,
        nodeCount: nodes.length,
      };
    } catch (err: any) {
      return {
        success: false,
        message: `PROXMOX_CONNECTION_FAILED`,
        error: err.message,
      };
    }
  }

  async getNextVmId(): Promise<number> {
    const data = await this.request<number>('/cluster/nextid');
    // VM ID 100 is reserved by convention — skip to 101
    return data <= 100 ? 101 : data;
  }

  async listStoragePools(
    node?: string
  ): Promise<
    { id: string; type: string; availableGB: number; totalGB: number; content: string[] }[]
  > {
    const targetNode = node || this.defaultNode;
    if (!targetNode) throw new Error('No node specified');

    const storages = await this.request<PveStorageInfo[]>(`/nodes/${targetNode}/storage`);
    return storages
      .filter((s) => s.active === 1 && s.enabled !== 0)
      .map((s) => ({
        id: s.storage,
        type: s.type,
        availableGB: Math.round((s.avail || 0) / 1073741824),
        totalGB: Math.round((s.total || 0) / 1073741824),
        content: (s.content || '').split(','),
      }))
      .filter((s) => s.content.includes('images') || s.content.includes('rootdir'));
  }

  // ---------------------------------------------------------------------------
  // Nodes
  // ---------------------------------------------------------------------------

  async listNodes(): Promise<NodeInfo[]> {
    const nodes = await this.request<PveNode[]>('/nodes');

    return nodes.map((n) => ({
      id: n.node,
      name: n.node,
      status: mapNodeStatus(n.status),
      cpu: n.cpu || 0,
      maxCpu: n.maxcpu || 0,
      mem: n.mem || 0,
      maxMem: n.maxmem || 0,
      disk: n.disk || 0,
      maxDisk: n.maxdisk || 0,
      uptime: n.uptime || 0,
    }));
  }

  async getNodeStats(nodeId: string): Promise<NodeStats> {
    const status = await this.request<PveNodeStatus>(`/nodes/${nodeId}/status`);

    return {
      cpu: status.cpu || 0,
      maxCpu: status.cpuinfo?.cpus || 0,
      mem: status.memory?.used || 0,
      maxMem: status.memory?.total || 0,
      disk: status.rootfs?.used || 0,
      maxDisk: status.rootfs?.total || 0,
      uptime: status.uptime || 0,
    };
  }

  // ---------------------------------------------------------------------------
  // VM Listing
  // ---------------------------------------------------------------------------

  async listVMs(nodeId?: string): Promise<VMInfo[]> {
    if (nodeId) {
      return this.listVMsOnNode(nodeId);
    }

    // Cluster-wide listing via /cluster/resources
    const resources = await this.request<PveResource[]>('/cluster/resources?type=vm');

    return resources
      .filter((r) => r.type === 'qemu' || r.type === 'lxc')
      .map((r) => mapResourceToVM(r));
  }

  private async listVMsOnNode(node: string): Promise<VMInfo[]> {
    const [qemuVMs, lxcContainers] = await Promise.all([
      this.request<PveVmStatus[]>(`/nodes/${node}/qemu`).catch(() => []),
      this.request<PveVmStatus[]>(`/nodes/${node}/lxc`).catch(() => []),
    ]);

    return [
      ...qemuVMs.map((vm) => mapVMToInfo(vm, node, 'vm')),
      ...lxcContainers.map((ct) => mapVMToInfo(ct, node, 'container')),
    ];
  }

  // ---------------------------------------------------------------------------
  // VM Details
  // ---------------------------------------------------------------------------

  async getVM(vmId: string): Promise<VMDetail> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);
    const endpoint = isQemu ? 'qemu' : 'lxc';

    const [status, config] = await Promise.all([
      this.request<PveVmStatus>(`/nodes/${node}/${endpoint}/${vmid}/status/current`),
      this.request<PveVmConfig>(`/nodes/${node}/${endpoint}/${vmid}/config`),
    ]);

    const base = mapStatusToVM(status, node, isQemu ? 'vm' : 'container');

    return {
      ...base,
      config: parseVMConfig(config, isQemu),
    };
  }

  // ---------------------------------------------------------------------------
  // VM Lifecycle
  // ---------------------------------------------------------------------------

  async startVM(vmId: string): Promise<void> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);
    const endpoint = isQemu ? 'qemu' : 'lxc';
    const taskId = await this.request<string>(`/nodes/${node}/${endpoint}/${vmid}/status/start`, {
      method: 'POST',
    });
    await this.waitForTask(node, taskId);
  }

  async stopVM(vmId: string): Promise<void> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);
    const endpoint = isQemu ? 'qemu' : 'lxc';
    const taskId = await this.request<string>(`/nodes/${node}/${endpoint}/${vmid}/status/stop`, {
      method: 'POST',
    });
    await this.waitForTask(node, taskId);
  }

  async rebootVM(vmId: string): Promise<void> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);
    const endpoint = isQemu ? 'qemu' : 'lxc';
    const taskId = await this.request<string>(`/nodes/${node}/${endpoint}/${vmid}/status/reboot`, {
      method: 'POST',
    });
    await this.waitForTask(node, taskId);
  }

  async deleteVM(vmId: string): Promise<void> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);
    const endpoint = isQemu ? 'qemu' : 'lxc';

    // Stop first if running
    try {
      const status = await this.request<PveVmStatus>(
        `/nodes/${node}/${endpoint}/${vmid}/status/current`
      );
      if (status.status === 'running') {
        const stopTask = await this.request<string>(
          `/nodes/${node}/${endpoint}/${vmid}/status/stop`,
          { method: 'POST' }
        );
        await this.waitForTask(node, stopTask);
      }
    } catch {
      // VM might already be stopped
    }

    const taskId = await this.request<string>(`/nodes/${node}/${endpoint}/${vmid}`, {
      method: 'DELETE',
    });
    await this.waitForTask(node, taskId);
  }

  async updateVM(
    vmId: string,
    config: { cores?: number; memory?: number; diskSize?: number }
  ): Promise<void> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);
    const endpoint = isQemu ? 'qemu' : 'lxc';

    // Update CPU and memory (can be done online or offline)
    const params: Record<string, string | number> = {};
    if (config.cores !== undefined) params.cores = config.cores;
    if (config.memory !== undefined) params.memory = config.memory;

    if (Object.keys(params).length > 0) {
      await this.request(`/nodes/${node}/${endpoint}/${vmid}/config`, {
        method: 'PUT',
        body: JSON.stringify(params),
      });
    }

    // Disk resize (only grow, Proxmox doesn't support shrink)
    if (config.diskSize !== undefined) {
      const currentConfig = await this.request<PveVmConfig>(
        `/nodes/${node}/${endpoint}/${vmid}/config`
      );
      // Find the main disk (virtio0 or scsi0)
      const diskKey = currentConfig.virtio0 ? 'virtio0' : currentConfig.scsi0 ? 'scsi0' : null;
      if (diskKey) {
        const currentDisk = currentConfig[diskKey] as string;
        const sizeMatch = currentDisk.match(/size=(\d+)G/);
        const currentSize = sizeMatch ? parseInt(sizeMatch[1]) : 0;
        if (config.diskSize > currentSize) {
          const diff = config.diskSize - currentSize;
          await this.request(`/nodes/${node}/${endpoint}/${vmid}/resize`, {
            method: 'PUT',
            body: JSON.stringify({ disk: diskKey, size: `+${diff}G` }),
          });
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Network / IP
  // ---------------------------------------------------------------------------

  async getVMIP(vmId: string): Promise<string | null> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);

    // Try QEMU guest agent first
    if (isQemu) {
      try {
        const result = await this.request<PveNetworkInterface[]>(
          `/nodes/${node}/qemu/${vmid}/agent/network-get-interfaces`
        );

        if (Array.isArray(result)) {
          for (const iface of result) {
            if (iface.name === 'lo') continue;
            if (iface['ip-addresses']) {
              for (const addr of iface['ip-addresses']) {
                if (addr['ip-address-type'] === 'ipv4' && !addr['ip-address'].startsWith('127.')) {
                  return addr['ip-address'];
                }
              }
            }
          }
        }
      } catch {
        // Guest agent not available
      }

      // Fallback to Cloud-Init config
      try {
        const config = await this.request<PveVmConfig>(`/nodes/${node}/qemu/${vmid}/config`);
        for (let i = 0; i <= 9; i++) {
          const val = config[`ipconfig${i}`] as string | undefined;
          if (val) {
            const match = val.match(/ip=([^\/,]+)/);
            if (match?.[1] && match[1] !== 'dhcp') {
              return match[1];
            }
          }
        }
      } catch {
        // Config not accessible
      }
    }

    return null;
  }

  // ---------------------------------------------------------------------------
  // Snapshots
  // ---------------------------------------------------------------------------

  async listSnapshots(vmId: string): Promise<SnapshotInfo[]> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);
    const endpoint = isQemu ? 'qemu' : 'lxc';

    const snapshots = await this.request<PveSnapshot[]>(
      `/nodes/${node}/${endpoint}/${vmid}/snapshot`
    );

    return snapshots
      .filter((s) => s.name !== 'current')
      .map((s) => ({
        id: s.name,
        name: s.name,
        description: s.description,
        createdAt: s.snaptime ? new Date(s.snaptime * 1000) : undefined,
        parent: s.parent,
      }));
  }

  async createSnapshot(vmId: string, name: string, description?: string): Promise<void> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);
    const endpoint = isQemu ? 'qemu' : 'lxc';

    const body: Record<string, string> = { snapname: name };
    if (description) body.description = description;

    const taskId = await this.request<string>(`/nodes/${node}/${endpoint}/${vmid}/snapshot`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    await this.waitForTask(node, taskId);
  }

  async restoreSnapshot(vmId: string, snapshotId: string): Promise<void> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);
    const endpoint = isQemu ? 'qemu' : 'lxc';

    const taskId = await this.request<string>(
      `/nodes/${node}/${endpoint}/${vmid}/snapshot/${snapshotId}/rollback`,
      { method: 'POST' }
    );
    await this.waitForTask(node, taskId);
  }

  async deleteSnapshot(vmId: string, snapshotId: string): Promise<void> {
    const { node, vmid, isQemu } = await this.resolveVM(vmId);
    const endpoint = isQemu ? 'qemu' : 'lxc';

    const taskId = await this.request<string>(
      `/nodes/${node}/${endpoint}/${vmid}/snapshot/${snapshotId}`,
      { method: 'DELETE' }
    );
    await this.waitForTask(node, taskId);
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  /**
   * Resolve a vmId string to its node, numeric vmid, and type.
   * vmId format: just the numeric ID (e.g. "120").
   * We search cluster resources to find which node it's on.
   */
  private async resolveVM(vmId: string): Promise<{
    node: string;
    vmid: number;
    isQemu: boolean;
  }> {
    const vmid = parseInt(vmId, 10);
    if (isNaN(vmid)) {
      throw new Error(`Invalid VM ID: ${vmId}`);
    }

    const resources = await this.request<PveResource[]>('/cluster/resources?type=vm');
    const match = resources.find((r) => r.vmid === vmid);

    if (!match) {
      throw new Error(`VM ${vmId} not found in cluster`);
    }

    return {
      node: match.node,
      vmid,
      isQemu: match.type === 'qemu',
    };
  }

  /**
   * Wait for a Proxmox task to complete
   */
  private async waitForTask(node: string, taskId: string, timeoutMs = 300_000): Promise<void> {
    const startTime = Date.now();
    const pollInterval = 2000;

    while (Date.now() - startTime < timeoutMs) {
      const status = await this.request<{ status: string; exitstatus?: string }>(
        `/nodes/${node}/tasks/${taskId}/status`
      );

      if (status.status === 'stopped') {
        if (status.exitstatus !== 'OK') {
          throw new Error(`Proxmox task failed: ${status.exitstatus}`);
        }
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }

    throw new Error(`Proxmox task ${taskId} timed out after ${timeoutMs}ms`);
  }
}

// =============================================================================
// Proxmox API response types (minimal, for internal mapping)
// =============================================================================

interface PveNode {
  node: string;
  status: string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  disk?: number;
  maxdisk?: number;
  uptime?: number;
}

interface PveNodeStatus {
  cpu?: number;
  cpuinfo?: { cpus?: number };
  memory?: { used?: number; total?: number };
  rootfs?: { used?: number; total?: number };
  uptime?: number;
}

interface PveResource {
  vmid: number;
  node: string;
  type: string;
  name?: string;
  status: string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  disk?: number;
  maxdisk?: number;
  uptime?: number;
}

interface PveVmStatus {
  vmid: number;
  name?: string;
  status?: string;
  qmpstatus?: string;
  cpu?: number;
  cpus?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  disk?: number;
  maxdisk?: number;
  uptime?: number;
}

interface PveVmConfig {
  cores?: number;
  sockets?: number;
  memory?: number;
  ostype?: string;
  agent?: number | string;
  virtio0?: string;
  scsi0?: string;
  [key: string]: unknown;
}

interface PveSnapshot {
  name: string;
  description?: string;
  snaptime?: number;
  parent?: string;
}

interface PveStorageInfo {
  storage: string;
  type: string;
  active?: number;
  enabled?: number;
  avail?: number;
  total?: number;
  content?: string;
}

interface PveNetworkInterface {
  name: string;
  'ip-addresses'?: Array<{
    'ip-address-type': string;
    'ip-address': string;
  }>;
}

// =============================================================================
// Mapping helpers (pure functions)
// =============================================================================

function mapNodeStatus(status: string): NodeInfo['status'] {
  switch (status) {
    case 'online':
      return 'online';
    case 'offline':
      return 'offline';
    default:
      return 'unknown';
  }
}

function mapVMStatus(status: string): VMInfo['status'] {
  switch (status) {
    case 'running':
      return 'running';
    case 'stopped':
      return 'stopped';
    case 'paused':
      return 'paused';
    default:
      return 'unknown';
  }
}

function mapResourceToVM(r: PveResource): VMInfo {
  return {
    id: String(r.vmid),
    name: r.name || `VM ${r.vmid}`,
    node: r.node,
    type: r.type === 'lxc' ? 'container' : 'vm',
    status: mapVMStatus(r.status),
    cpu: r.cpu || 0,
    cpus: r.maxcpu || 0,
    mem: r.mem || 0,
    maxMem: r.maxmem || 0,
    disk: r.disk || 0,
    maxDisk: r.maxdisk || 0,
    uptime: r.uptime || 0,
  };
}

function mapVMToInfo(vm: PveVmStatus, node: string, type: VMInfo['type']): VMInfo {
  return {
    id: String(vm.vmid),
    name: vm.name || `${type === 'vm' ? 'VM' : 'CT'} ${vm.vmid}`,
    node,
    type,
    status: mapVMStatus(vm.status || ''),
    cpu: vm.cpu || 0,
    cpus: vm.cpus || vm.maxcpu || 0,
    mem: vm.mem || 0,
    maxMem: vm.maxmem || 0,
    disk: vm.disk || 0,
    maxDisk: vm.maxdisk || 0,
    uptime: vm.uptime || 0,
  };
}

function mapStatusToVM(status: PveVmStatus, node: string, type: VMInfo['type']): VMInfo {
  return {
    id: String(status.vmid),
    name: status.name || `${type === 'vm' ? 'VM' : 'CT'} ${status.vmid}`,
    node,
    type,
    status: mapVMStatus(status.status || status.qmpstatus || ''),
    cpu: status.cpu || 0,
    cpus: status.cpus || 0,
    mem: status.mem || 0,
    maxMem: status.maxmem || 0,
    disk: status.disk || 0,
    maxDisk: status.maxdisk || 0,
    uptime: status.uptime || 0,
  };
}

function parseVMConfig(config: PveVmConfig, isQemu: boolean): VMDetail['config'] {
  const networks: NetworkInfo[] = [];
  const disks: DiskInfo[] = [];

  // Parse network interfaces (net0 through net9)
  for (let i = 0; i < 10; i++) {
    const netKey = `net${i}`;
    if (config[netKey]) {
      const net = parseNetworkConfig(config[netKey] as string, netKey);
      if (net) networks.push(net);
    }
  }

  // Parse disks
  const diskKeys = isQemu
    ? ['scsi0', 'scsi1', 'scsi2', 'virtio0', 'virtio1', 'ide0', 'ide1', 'sata0', 'sata1']
    : ['rootfs', 'mp0', 'mp1', 'mp2'];

  for (const key of diskKeys) {
    if (config[key]) {
      const d = parseDiskConfig(config[key] as string, key);
      if (d) disks.push(d);
    }
  }

  return {
    cores: config.cores || 1,
    sockets: config.sockets || 1,
    memory: config.memory || 512,
    networks,
    disks,
    osType: config.ostype,
    hasAgent: config.agent === 1 || config.agent === '1',
  };
}

function parseNetworkConfig(netString: string, id: string): NetworkInfo | null {
  // Format: virtio=AA:BB:CC:DD:EE:FF,bridge=vmbr0,firewall=1
  const parts = netString.split(',');
  const info: NetworkInfo = { id };

  for (const part of parts) {
    const [key, value] = part.split('=');
    if (key === 'bridge') info.bridge = value;
    else if (key === 'virtio' || key === 'e1000' || key === 'rtl8139') {
      info.model = key;
      info.macAddress = value;
    } else if (key === 'firewall') info.firewall = value === '1';
    else if (key === 'tag') info.vlanTag = parseInt(value);
  }

  return info;
}

function parseDiskConfig(diskString: string, id: string): DiskInfo | null {
  // Format: local-lvm:vm-100-disk-0,size=32G
  const parts = diskString.split(',');
  const [storageInfo] = parts;

  if (!storageInfo.includes(':')) return null;

  const [storage] = storageInfo.split(':');
  let size = 0;

  for (const part of parts) {
    if (part.startsWith('size=')) {
      const sizeStr = part.replace('size=', '');
      if (sizeStr.endsWith('G')) {
        size = parseInt(sizeStr) * 1024 * 1024 * 1024;
      } else if (sizeStr.endsWith('M')) {
        size = parseInt(sizeStr) * 1024 * 1024;
      } else if (sizeStr.endsWith('T')) {
        size = parseInt(sizeStr) * 1024 * 1024 * 1024 * 1024;
      } else {
        size = parseInt(sizeStr);
      }
    }
  }

  return { id, storage, size };
}
