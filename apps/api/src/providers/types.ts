import type { ProviderType } from '../generated/prisma/client.js';

// =============================================================================
// Shared types for all infrastructure providers
// =============================================================================

export interface NodeInfo {
  id: string;
  name: string;
  status: 'online' | 'offline' | 'unknown';
  cpu: number;       // Current usage (0-1)
  maxCpu: number;    // Total cores
  mem: number;       // Used bytes
  maxMem: number;    // Total bytes
  disk: number;      // Used bytes
  maxDisk: number;   // Total bytes
  uptime: number;    // Seconds
}

export interface NodeStats {
  cpu: number;
  maxCpu: number;
  mem: number;
  maxMem: number;
  disk: number;
  maxDisk: number;
  uptime: number;
}

export interface VMInfo {
  id: string;            // Provider-specific VM ID (e.g. Proxmox vmid, Hetzner server id)
  name: string;
  node?: string;         // Node the VM runs on (Proxmox-specific)
  type: 'vm' | 'container';
  status: 'running' | 'stopped' | 'paused' | 'unknown';
  cpu: number;           // Current CPU usage
  cpus: number;          // Allocated vCPUs
  mem: number;           // Used memory bytes
  maxMem: number;        // Allocated memory bytes
  disk: number;          // Used disk bytes
  maxDisk: number;       // Allocated disk bytes
  uptime: number;        // Seconds
  ipAddress?: string;
}

export interface VMDetail extends VMInfo {
  config: {
    cores: number;
    sockets?: number;
    memory: number;        // MB
    networks: NetworkInfo[];
    disks: DiskInfo[];
    osType?: string;
    hasAgent?: boolean;
  };
}

export interface NetworkInfo {
  id: string;
  bridge?: string;
  model?: string;
  macAddress?: string;
  ipAddress?: string;
  firewall?: boolean;
  vlanTag?: number;
}

export interface DiskInfo {
  id: string;
  storage: string;
  size: number;           // Bytes
  format?: string;
}

export interface SnapshotInfo {
  id: string;
  name: string;
  description?: string;
  createdAt?: Date;
  parent?: string;
}

export interface ProviderCredentials {
  [key: string]: unknown;
}

// Proxmox-specific credentials
export interface ProxmoxCredentials extends ProviderCredentials {
  endpoint: string;        // https://proxmox.local:8006
  apiToken?: string;       // Combined: user@realm!tokenid=secret
  tokenId?: string;        // Separate: user@realm!tokenid
  tokenSecret?: string;    // Separate: uuid secret
  defaultNode?: string;
}

// Hetzner-specific credentials
export interface HetznerCredentials extends ProviderCredentials {
  apiToken: string;
}

// DigitalOcean-specific credentials
export interface DigitalOceanCredentials extends ProviderCredentials {
  apiToken: string;
}

// AWS-specific credentials
export interface AWSCredentials extends ProviderCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

// Bare Metal SSH credentials
export interface BareMetalCredentials extends ProviderCredentials {
  host: string;
  port?: number;
  username: string;
  privateKey?: string;
  password?: string;
}

// =============================================================================
// InfraProvider interface — all providers must implement this
// =============================================================================

export interface InfraProvider {
  readonly type: ProviderType;

  // Connection
  testConnection(): Promise<{ success: boolean; message: string; nodes?: string[]; nodeCount?: number; error?: string }>;
  disconnect(): void;

  // Node management (for node-based providers like Proxmox)
  listNodes(): Promise<NodeInfo[]>;
  getNodeStats(nodeId: string): Promise<NodeStats>;

  // VM management
  listVMs(nodeId?: string): Promise<VMInfo[]>;
  getVM(vmId: string): Promise<VMDetail>;
  startVM(vmId: string): Promise<void>;
  stopVM(vmId: string): Promise<void>;
  rebootVM(vmId: string): Promise<void>;
  deleteVM(vmId: string): Promise<void>;
  updateVM(vmId: string, config: { cores?: number; memory?: number; diskSize?: number }): Promise<void>;

  // Network
  getVMIP(vmId: string): Promise<string | null>;

  // Snapshots
  listSnapshots(vmId: string): Promise<SnapshotInfo[]>;
  createSnapshot(vmId: string, name: string, description?: string): Promise<void>;
  restoreSnapshot(vmId: string, snapshotId: string): Promise<void>;
  deleteSnapshot(vmId: string, snapshotId: string): Promise<void>;
}

// =============================================================================
// Provider factory function signature
// =============================================================================

export type ProviderFactory = (credentials: ProviderCredentials) => InfraProvider;
