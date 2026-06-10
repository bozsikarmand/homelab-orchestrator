// Shared types and utilities

export { showWhenSatisfied, filterVisibleVariables } from './showWhen.js';
export type { ShowWhenCondition, ShowWhenVariable, ShowWhenConfig } from './showWhen.js';

export interface Server {
  id: string;
  name: string;
  ipAddress: string;
  sshUser: string;
  status: 'PENDING' | 'CONNECTING' | 'CONNECTED' | 'HARDENING' | 'READY' | 'ERROR';
  hardened: boolean;
  cpuCores?: number;
  memoryMB?: number;
  diskGB?: number;
}

export interface Service {
  id: string;
  serverId: string;
  catalogSlug: string;
  name: string;
  vmId?: number;
  ipAddress?: string;
  status: 'PENDING' | 'DEPLOYING' | 'RUNNING' | 'STOPPED' | 'ERROR' | 'DESTROYING';
  config: Record<string, unknown>;
}

export interface Job {
  id: string;
  type: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  serverId?: string;
  serviceId?: string;
  progress: number;
  error?: string;
  createdAt: string;
  completedAt?: string;
}

export interface ServiceDefinition {
  slug: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  icon: string;
  category: string;
  resources: {
    minCores: number;
    minMemoryMB: number;
    minDiskGB: number;
  };
  dependencies: string[];
  variables: ServiceVariable[];
}

export interface ServiceVariable {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'password' | 'select';
  default?: unknown;
  required?: boolean;
  label: string;
  description?: string;
}
