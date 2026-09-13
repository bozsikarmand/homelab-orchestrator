// Shared types for the pluggable secrets backends.
import type { JobLogger } from '../../jobs/log.js';

export interface SecretsManagerHealth {
  healthy: boolean;
}

export interface SecretsManagerCapabilities {
  /** Supports dynamic database credentials (e.g. OpenBao Database Engine, Infisical dynamic secrets). */
  databaseEngine: boolean;
  /** Supports installing an on-VM agent that renders secret templates to files. */
  agentTemplates: boolean;
  /** Supports a managed encryption service for SystemConfig values. */
  transitEncryption: boolean;
  /** Supports creation/revocation of service or root tokens. */
  tokenRotation: boolean;
}

export interface AgentTemplate {
  name: string;
  field: string;
  destination: string;
  perms?: string;
}

export interface InstallAgentParams {
  serviceId: string;
  serviceSlug: string;
  vmRole: string;
  vmIp: string;
  sshArgs: string[];
  templates: AgentTemplate[];
  openbaoAddr?: string;
  logger: JobLogger;
}

export interface AgentCredentials {
  /** OpenBao AppRole credentials */
  roleId?: string;
  secretId?: string;
  openbaoAddr?: string;
  /** Infisical machine identity credentials */
  clientId?: string;
  clientSecret?: string;
  infisicalAddr?: string;
}

export interface DatabaseRegistrationParams {
  serviceId: string;
  dbType: 'oracle' | 'postgres';
  host: string;
  port: number;
  serviceName?: string;
  database?: string;
  adminUsername: string;
  adminPassword: string;
}

export interface DynamicCredential {
  username: string;
  password: string;
  leaseId?: string;
  leaseDuration?: number;
}

export interface RotateTokenResult {
  newTokenPrefix: string;
}

export interface SecretsManager {
  readonly backend: string;
  readonly capabilities: SecretsManagerCapabilities;
  healthCheck(): Promise<SecretsManagerHealth>;
  readServiceSecrets(
    serviceSlug: string,
    instanceId: string
  ): Promise<Record<string, string> | null>;
  writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>
  ): Promise<void>;
  deleteServiceSecrets(serviceSlug: string, instanceId: string): Promise<void>;
  installAgent(params: InstallAgentParams): Promise<void>;
  /**
   * Prepare on-VM agent credentials without installing the agent.
   * Used when the agent installation is handled inside Terraform.
   */
  prepareAgentCredentials(
    params: Pick<InstallAgentParams, 'serviceId' | 'vmRole' | 'vmIp'>
  ): Promise<AgentCredentials | null>;
  cleanupAgent(serviceId: string): Promise<void>;
  registerDatabase(params: DatabaseRegistrationParams): Promise<void>;
  unregisterDatabase(serviceId: string, dbType?: 'oracle' | 'postgres'): Promise<void>;
  getDatabaseCredential(serviceId: string, role: string): Promise<DynamicCredential | null>;
  rotateToken(): Promise<RotateTokenResult>;
}
