import { readFileSync } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { OpenBaoClient } from './openbao.js';
import { getConfigService } from './config.js';
import type { JobLogger } from '../jobs/log.js';

const execFileAsync = promisify(execFile);

/**
 * Generic secrets manager abstraction for service-level secrets and
 * backend-specific lifecycle operations (on-VM agents, dynamic DB credentials,
 * token rotation).
 *
 * The concrete backend is selected via the SECRETS_BACKEND environment variable
 * (openbao, infisical, bitwarden). When the variable is not set, openbao is
 * used for backwards compatibility.
 */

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
  prepareAgentCredentials(params: Pick<InstallAgentParams, 'serviceId' | 'vmRole' | 'vmIp'>): Promise<AgentCredentials | null>;
  cleanupAgent(serviceId: string): Promise<void>;
  registerDatabase(params: DatabaseRegistrationParams): Promise<void>;
  unregisterDatabase(serviceId: string, dbType?: 'oracle' | 'postgres'): Promise<void>;
  getDatabaseCredential(serviceId: string, role: string): Promise<DynamicCredential | null>;
  rotateToken(): Promise<RotateTokenResult>;
}

// ---------------------------------------------------------------------------
// OpenBao backend
// ---------------------------------------------------------------------------

class OpenBaoSecretsManager implements SecretsManager {
  readonly backend = 'openbao';
  readonly capabilities: SecretsManagerCapabilities = {
    databaseEngine: true,
    agentTemplates: true,
    transitEncryption: true,
    tokenRotation: true,
  };
  constructor(private client: OpenBaoClient) {}

  healthCheck(): Promise<SecretsManagerHealth> {
    return this.client.healthCheck();
  }

  readServiceSecrets(
    serviceSlug: string,
    instanceId: string
  ): Promise<Record<string, string> | null> {
    return this.client.readServiceSecrets(serviceSlug, instanceId);
  }

  writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>
  ): Promise<void> {
    return this.client.writeServiceSecrets(serviceSlug, instanceId, secrets);
  }

  deleteServiceSecrets(serviceSlug: string, instanceId: string): Promise<void> {
    return this.client.deleteServiceSecrets(serviceSlug, instanceId);
  }

  async installAgent(params: InstallAgentParams): Promise<void> {
    const health = await this.client.healthCheck();
    if (!health.healthy) {
      throw new Error('OpenBao is not healthy');
    }
    const baoVersion = health.version || '2.5.1';

    if (!params.openbaoAddr) {
      throw new Error('OpenBao address is required for agent installation');
    }

    const target = `deploy@${params.vmIp}`;
    const appRole = await this.client.createVmAppRole({
      serviceId: params.serviceId,
      vmRole: params.vmRole as 'db' | 'web' | 'proxy' | 'app',
      vmIp: params.vmIp,
    });

    // Install agent binary
    await execFileAsync(
      'ssh',
      [
        ...params.sshArgs,
        target,
        `curl -fSL https://github.com/openbao/openbao/releases/download/v${baoVersion}/bao_${baoVersion}_Linux_x86_64.tar.gz | sudo tar xz -C /usr/local/bin bao && sudo chmod 755 /usr/local/bin/bao`,
      ],
      { timeout: 120000 }
    );

    // Create agent user and directories
    await execFileAsync(
      'ssh',
      [
        ...params.sshArgs,
        target,
        'sudo id openbao-agent &>/dev/null || sudo useradd --system --home-dir /etc/openbao-agent --shell /usr/sbin/nologin openbao-agent && ' +
          'sudo mkdir -p /etc/openbao-agent /var/lib/openbao-agent/rendered && ' +
          'sudo chown openbao-agent:openbao-agent /etc/openbao-agent /var/lib/openbao-agent /var/lib/openbao-agent/rendered && ' +
          'sudo chmod 750 /etc/openbao-agent /var/lib/openbao-agent',
      ],
      { timeout: 30000 }
    );

    // Write AppRole credentials
    await execFileAsync(
      'ssh',
      [
        ...params.sshArgs,
        target,
        `sudo tee /etc/openbao-agent/role-id > /dev/null <<'ROLE'\n${appRole.roleId}\nROLE\n` +
          `sudo tee /etc/openbao-agent/secret-id > /dev/null <<'SECRET'\n${appRole.secretId}\nSECRET\n` +
          'sudo chmod 600 /etc/openbao-agent/role-id /etc/openbao-agent/secret-id && ' +
          'sudo chown openbao-agent:openbao-agent /etc/openbao-agent/role-id /etc/openbao-agent/secret-id',
      ],
      { timeout: 15000 }
    );

    // Build base agent.hcl
    const tlsSkipVerify = process.env.OPENBAO_TLS_SKIP_VERIFY === 'true';
    const openbaoCaCert = process.env.OPENBAO_CA_CERT_PATH;
    const tlsConfig = openbaoCaCert
      ? `  ca_cert = "${openbaoCaCert}"`
      : tlsSkipVerify
        ? '  tls_skip_verify = true'
        : '  tls_skip_verify = false';

    const agentHcl = `vault {
  address = "${params.openbaoAddr}"
${tlsConfig}
}
auto_auth {
  method "approle" {
    config = {
      role_id_file_path   = "/etc/openbao-agent/role-id"
      secret_id_file_path = "/etc/openbao-agent/secret-id"
      remove_secret_id_file_after_reading = false
    }
  }
  sink "file" {
    config = {
      path = "/var/lib/openbao-agent/token"
      mode = 0600
    }
  }
}`;

    // Write base agent.hcl config. Templates will be appended below if any.
    await execFileAsync(
      'ssh',
      [
        ...params.sshArgs,
        target,
        `sudo tee /etc/openbao-agent/agent.hcl > /dev/null <<'EOHCL'\n${agentHcl}\nEOHCL\n` +
          'sudo chmod 640 /etc/openbao-agent/agent.hcl && ' +
          'sudo chown openbao-agent:openbao-agent /etc/openbao-agent/agent.hcl',
      ],
      { timeout: 15000 }
    );

    // Register templates if any
    if (params.templates.length > 0) {
      await execFileAsync(
        'ssh',
        [
          ...params.sshArgs,
          target,
          'sudo mkdir -p /etc/openbao-agent/templates && ' +
            'sudo chown openbao-agent:openbao-agent /etc/openbao-agent/templates',
        ],
        { timeout: 15000 }
      );

      const secretPath = `secret/data/services/${params.serviceSlug}/${params.serviceId}`;

      for (const tpl of params.templates) {
        const tplContent = `{{ with secret "${secretPath}" }}{{ .Data.data.${tpl.field} }}{{ end }}`;
        const stanza = `\ntemplate {\n  source      = "/etc/openbao-agent/templates/${tpl.name}.tpl"\n  destination = "${tpl.destination}"\n  perms       = "${tpl.perms ?? '0640'}"\n}\n`;

        await execFileAsync(
          'ssh',
          [
            ...params.sshArgs,
            target,
            `sudo tee /etc/openbao-agent/templates/${tpl.name}.tpl > /dev/null <<'EOTPL'\n${tplContent}\nEOTPL\n` +
              `sudo chown openbao-agent:openbao-agent /etc/openbao-agent/templates/${tpl.name}.tpl && ` +
              `sudo tee -a /etc/openbao-agent/agent.hcl > /dev/null <<'EOSTANZA'${stanza}EOSTANZA`,
          ],
          { timeout: 15000 }
        );

        await params.logger.info(
          `Registered OpenBao Agent template ${tpl.name} -> ${tpl.destination}`
        );
      }
    }

    // Write systemd service
    const serviceUnit = `[Unit]
Description=OpenBao Agent
After=network-online.target
Wants=network-online.target
[Service]
User=openbao-agent
Group=openbao-agent
ExecStart=/usr/local/bin/bao agent -config=/etc/openbao-agent/agent.hcl
ExecReload=/bin/kill -HUP $MAINPID
KillSignal=SIGTERM
Restart=on-failure
RestartSec=5
LimitNOFILE=65536
ProtectSystem=full
ProtectHome=true
NoNewPrivileges=true
PrivateDevices=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target`;

    await execFileAsync(
      'ssh',
      [
        ...params.sshArgs,
        target,
        `sudo tee /etc/systemd/system/openbao-agent.service > /dev/null <<'EOUNIT'\n${serviceUnit}\nEOUNIT\n` +
          'sudo systemctl daemon-reload && sudo systemctl enable --now openbao-agent',
      ],
      { timeout: 30000 }
    );

    // Set ACLs so service accounts can read rendered secrets
    if (params.vmRole === 'db' || params.vmRole === 'app') {
      await execFileAsync(
        'ssh',
        [
          ...params.sshArgs,
          target,
          'for u in oracle postgres mysql; do ' +
            '  id "$u" >/dev/null 2>&1 || continue; ' +
            '  sudo setfacl -m "u:$u:--x" /var/lib/openbao-agent || true; ' +
            '  sudo setfacl -m "u:$u:r-x" /var/lib/openbao-agent/rendered || true; ' +
            '  sudo setfacl -d -m "u:$u:r--" /var/lib/openbao-agent/rendered || true; ' +
            'done',
        ],
        { timeout: 30000 }
      );
    }
  }

  async prepareAgentCredentials(
    params: Pick<InstallAgentParams, 'serviceId' | 'vmRole' | 'vmIp'>
  ): Promise<AgentCredentials | null> {
    const health = await this.client.healthCheck();
    if (!health.healthy) {
      throw new Error('OpenBao is not healthy');
    }

    const { serviceRepository } = await import('../repositories/service.js');
    const openbaoService = await serviceRepository.findFirst({
      where: { catalogSlug: 'openbao', status: 'RUNNING' },
      select: { outputs: true, ipAddress: true },
    });
    if (!openbaoService) {
      return null;
    }

    const baoOutputs = openbaoService.outputs as Record<string, unknown> | null;
    const apiAddrOutput = baoOutputs?.api_addr;
    const openbaoAddr =
      (typeof apiAddrOutput === 'string'
        ? apiAddrOutput
        : typeof apiAddrOutput === 'object' && apiAddrOutput !== null
          ? ((apiAddrOutput as Record<string, unknown>).value as string | undefined)
          : undefined) ??
      (openbaoService.ipAddress ? `https://${openbaoService.ipAddress}:8200` : undefined);
    if (!openbaoAddr) {
      return null;
    }

    const appRole = await this.client.createVmAppRole({
      serviceId: params.serviceId,
      vmRole: params.vmRole as 'db' | 'web' | 'proxy' | 'app',
      vmIp: params.vmIp,
    });

    return {
      roleId: appRole.roleId,
      secretId: appRole.secretId,
      openbaoAddr,
    };
  }

  async cleanupAgent(serviceId: string): Promise<void> {
    for (const role of ['db', 'web', 'proxy', 'app']) {
      await this.client.deleteVmAppRole(serviceId, role);
    }
  }

  async registerDatabase(params: DatabaseRegistrationParams): Promise<void> {
    const { getOpenBaoDatabaseService } = await import('./openbao-database.js');
    const dbService = await getOpenBaoDatabaseService();
    if (!dbService) {
      throw new Error('OpenBao Database Engine not available');
    }

    if (params.dbType === 'oracle') {
      await dbService.registerOracleDb({
        serviceId: params.serviceId,
        host: params.host,
        port: params.port,
        serviceName: params.serviceName || 'FREEPDB1',
        sysPassword: params.adminPassword,
      });
    } else {
      await dbService.registerPostgresDb({
        serviceId: params.serviceId,
        host: params.host,
        port: params.port,
        database: params.database || 'postgres',
        username: params.adminUsername,
        password: params.adminPassword,
      });
    }
  }

  async unregisterDatabase(serviceId: string, _dbType?: 'oracle' | 'postgres'): Promise<void> {
    const { getOpenBaoDatabaseService } = await import('./openbao-database.js');
    const dbService = await getOpenBaoDatabaseService();
    if (!dbService) return;
    await dbService.unregisterService(serviceId);
  }

  async getDatabaseCredential(serviceId: string, role: string): Promise<DynamicCredential | null> {
    const { getOpenBaoDatabaseService } = await import('./openbao-database.js');
    const dbService = await getOpenBaoDatabaseService();
    if (!dbService) return null;
    try {
      return await dbService.getCredentials(role);
    } catch {
      return null;
    }
  }

  async rotateToken(): Promise<RotateTokenResult> {
    const { getSecretRotationService } = await import('./secret-rotation.js');
    return getSecretRotationService().rotateOpenBaoRootToken();
  }
}

// ---------------------------------------------------------------------------
// Infisical backend
// ---------------------------------------------------------------------------

interface InfisicalSecret {
  secretKey: string;
  secretValue: string;
}

interface InfisicalListResponse {
  secrets?: InfisicalSecret[];
}

interface InfisicalProjectResponse {
  project?: {
    slug?: string;
    organizationId?: string;
  };
}

interface InfisicalIdentity {
  identity?: {
    id?: string;
    name?: string;
  };
}

interface InfisicalClientSecretResponse {
  clientSecret?: string;
  clientSecretData?: {
    id?: string;
    clientSecretPrefix?: string;
  };
}

class InfisicalSecretsManager implements SecretsManager {
  readonly backend = 'infisical';
  readonly capabilities: SecretsManagerCapabilities = {
    databaseEngine: true,
    agentTemplates: true,
    transitEncryption: false,
    tokenRotation: false,
  };
  private baseUrl: string;
  private token: string;
  private projectId: string;
  private environment: string;
  private caCertPath?: string;
  private agentClientId?: string;
  private agentClientSecret?: string;

  constructor() {
    this.baseUrl = (process.env.INFISICAL_API_URL || 'https://app.infisical.com').replace(
      /\/+$/,
      ''
    );
    this.token = process.env.INFISICAL_TOKEN || '';
    this.projectId = process.env.INFISICAL_PROJECT_ID || '';
    this.environment = process.env.INFISICAL_ENVIRONMENT || 'prod';
    this.caCertPath = process.env.INFISICAL_CA_CERT_PATH;
    this.agentClientId = process.env.INFISICAL_AGENT_CLIENT_ID;
    this.agentClientSecret = process.env.INFISICAL_AGENT_CLIENT_SECRET;

    if (!this.token) throw new Error('INFISICAL_TOKEN is required');
    if (!this.projectId) throw new Error('INFISICAL_PROJECT_ID is required');
  }

  async healthCheck(): Promise<SecretsManagerHealth> {
    const url =
      `${this.baseUrl}/api/v3/secrets?` +
      `workspaceId=${encodeURIComponent(this.projectId)}` +
      `&environment=${encodeURIComponent(this.environment)}` +
      `&secretPath=%2F` +
      `&limit=1`;
    try {
      const data = await this.request<InfisicalListResponse>(url);
      return { healthy: data !== null };
    } catch {
      return { healthy: false };
    }
  }

  private servicePath(serviceSlug: string, instanceId: string): string {
    return `/services/${serviceSlug}/${instanceId}`;
  }

  private async request<T>(url: string, init: RequestInit = {}): Promise<T | null> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      'Content-Type': 'application/json',
      ...((init.headers as Record<string, string>) || {}),
    };

    try {
      let response: Response;
      if (this.caCertPath) {
        const undici = await import('undici');
        const ca = readFileSync(this.caCertPath);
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
      throw new Error(
        `Infisical request failed (${url}): ${err instanceof Error ? err.message : err}`
      );
    }
  }

  async readServiceSecrets(
    serviceSlug: string,
    instanceId: string
  ): Promise<Record<string, string> | null> {
    const secretPath = this.servicePath(serviceSlug, instanceId);
    const url =
      `${this.baseUrl}/api/v3/secrets?` +
      `workspaceId=${encodeURIComponent(this.projectId)}` +
      `&environment=${encodeURIComponent(this.environment)}` +
      `&secretPath=${encodeURIComponent(secretPath)}`;

    const data = await this.request<InfisicalListResponse>(url);
    if (!data?.secrets?.length) return null;

    return data.secrets.reduce<Record<string, string>>((acc, s) => {
      acc[s.secretKey] = s.secretValue;
      return acc;
    }, {});
  }

  async writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>
  ): Promise<void> {
    const secretPath = this.servicePath(serviceSlug, instanceId);

    for (const [key, value] of Object.entries(secrets)) {
      const name = encodeURIComponent(key);
      const existing = await this.request<{ secret?: InfisicalSecret }>(
        `${this.baseUrl}/api/v3/secrets/raw/${name}?` +
          `workspaceId=${encodeURIComponent(this.projectId)}` +
          `&environment=${encodeURIComponent(this.environment)}` +
          `&secretPath=${encodeURIComponent(secretPath)}`
      );

      const body = JSON.stringify({
        workspaceId: this.projectId,
        environment: this.environment,
        secretPath,
        secretName: key,
        secretValue: value,
      });

      if (existing?.secret) {
        await this.request<{ secret?: InfisicalSecret }>(
          `${this.baseUrl}/api/v3/secrets/raw/${name}`,
          { method: 'PATCH', body }
        );
      } else {
        await this.request<{ secret?: InfisicalSecret }>(`${this.baseUrl}/api/v3/secrets/raw`, {
          method: 'POST',
          body,
        });
      }
    }
  }

  async deleteServiceSecrets(serviceSlug: string, instanceId: string): Promise<void> {
    const secretPath = this.servicePath(serviceSlug, instanceId);
    const existing = await this.readServiceSecrets(serviceSlug, instanceId);
    if (!existing) return;

    for (const key of Object.keys(existing)) {
      const name = encodeURIComponent(key);
      await this.request<unknown>(
        `${this.baseUrl}/api/v3/secrets/raw/${name}?` +
          `workspaceId=${encodeURIComponent(this.projectId)}` +
          `&environment=${encodeURIComponent(this.environment)}` +
          `&secretPath=${encodeURIComponent(secretPath)}`,
        { method: 'DELETE' }
      );
    }
  }

  async installAgent(params: InstallAgentParams): Promise<void> {
    const target = `deploy@${params.vmIp}`;

    // Install official Infisical CLI
    await execFileAsync(
      'ssh',
      [
        ...params.sshArgs,
        target,
        'curl -fsSL https://infisical-cli.s3.amazonaws.com/get.sh | bash',
      ],
      { timeout: 120000 }
    );

    // Resolve credentials: use pre-created universal auth if available
    let clientId = this.agentClientId;
    let clientSecret = this.agentClientSecret;
    let identityId: string | undefined;

    if (!clientId || !clientSecret) {
      const project = await this.request<InfisicalProjectResponse>(
        `${this.baseUrl}/api/v1/projects/${encodeURIComponent(this.projectId)}`
      );
      const orgId = project?.project?.organizationId;
      const name = `homelab-agent-${params.serviceId}-${params.vmRole}`;

      const identity = await this.request<InfisicalIdentity>(`${this.baseUrl}/api/v1/identities`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          organizationId: orgId,
          role: 'no-access',
        }),
      });
      identityId = identity?.identity?.id;
      if (!identityId) {
        throw new Error('Failed to create Infisical machine identity');
      }

      // Add identity to project as member
      await this.request<unknown>(
        `${this.baseUrl}/api/v1/projects/${encodeURIComponent(
          this.projectId
        )}/memberships/identities/${encodeURIComponent(identityId)}`,
        {
          method: 'POST',
          body: JSON.stringify({ roles: [{ role: 'member' }] }),
        }
      );

      // Create universal auth client secret
      const clientSecretRes = await this.request<InfisicalClientSecretResponse>(
        `${this.baseUrl}/api/v1/auth/universal-auth/identities/${encodeURIComponent(
          identityId
        )}/client-secrets`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      clientId = identityId;
      clientSecret = clientSecretRes?.clientSecret;
      if (!clientSecret) {
        throw new Error('Failed to create Infisical universal auth client secret');
      }

      // Persist identityId for cleanup
      const configService = getConfigService();
      const configKey = `secrets.infisical.agents.${params.serviceId}`;
      const existing = (await configService.getConfig<Record<string, string>>(configKey)) || {};
      existing[params.vmRole] = identityId;
      await configService.setConfig(configKey, existing);
    }

    // Write agent credentials
    await execFileAsync(
      'ssh',
      [
        ...params.sshArgs,
        target,
        'sudo mkdir -p /etc/infisical-agent && ' +
          `sudo tee /etc/infisical-agent/client-id > /dev/null <<'EOF'\n${clientId}\nEOF\n` +
          `sudo tee /etc/infisical-agent/client-secret > /dev/null <<'EOF'\n${clientSecret}\nEOF\n` +
          'sudo chmod 600 /etc/infisical-agent/client-id /etc/infisical-agent/client-secret',
      ],
      { timeout: 15000 }
    );

    // Build agent config with inline templates
    const templateEntries = params.templates.map((tpl) => {
      const content = `{{ with getSecretByName "${this.projectId}" "${this.environment}" "/services/${params.serviceSlug}/${params.serviceId}" "${tpl.field}" }}{{ .Value }}{{ end }}`;
      return `  - template-content: '${content.replace(/'/g, "'\\''")}'\n    destination-path: ${tpl.destination}\n    config:\n      polling-interval: 60s`;
    });

    const agentYaml = `infisical:\n  address: "${this.baseUrl}"\nauth:\n  type: universal-auth\n  config:\n    client-id: /etc/infisical-agent/client-id\n    client-secret: /etc/infisical-agent/client-secret\n    remove_client_secret_on_read: false\ntemplates:\n${templateEntries.join('\n') || '  []'}`;

    await execFileAsync(
      'ssh',
      [
        ...params.sshArgs,
        target,
        `sudo tee /etc/infisical-agent/agent.yaml > /dev/null <<'EOF'\n${agentYaml}\nEOF\n` +
          'sudo chmod 640 /etc/infisical-agent/agent.yaml',
      ],
      { timeout: 15000 }
    );

    // Write systemd service
    const serviceUnit = `[Unit]
Description=Infisical Agent
After=network-online.target
Wants=network-online.target
[Service]
User=root
Group=root
ExecStart=/usr/local/bin/infisical agent --config=/etc/infisical-agent/agent.yaml
ExecReload=/bin/kill -HUP $MAINPID
KillSignal=SIGTERM
Restart=on-failure
RestartSec=5
LimitNOFILE=65536
[Install]
WantedBy=multi-user.target`;

    await execFileAsync(
      'ssh',
      [
        ...params.sshArgs,
        target,
        `sudo tee /etc/systemd/system/infisical-agent.service > /dev/null <<'EOF'\n${serviceUnit}\nEOF\n` +
          'sudo systemctl daemon-reload && sudo systemctl enable --now infisical-agent',
      ],
      { timeout: 30000 }
    );

    await params.logger.info(`Infisical Agent installed on ${params.vmRole} VM (${params.vmIp})`);
  }

  async prepareAgentCredentials(
    params: Pick<InstallAgentParams, 'serviceId' | 'vmRole' | 'vmIp'>
  ): Promise<AgentCredentials | null> {
    if (this.agentClientId && this.agentClientSecret) {
      return {
        clientId: this.agentClientId,
        clientSecret: this.agentClientSecret,
        infisicalAddr: this.baseUrl,
      };
    }

    const project = await this.request<InfisicalProjectResponse>(
      `${this.baseUrl}/api/v1/projects/${encodeURIComponent(this.projectId)}`
    );
    const orgId = project?.project?.organizationId;
    const name = `homelab-agent-${params.serviceId}-${params.vmRole}`;

    const identity = await this.request<InfisicalIdentity>(`${this.baseUrl}/api/v1/identities`, {
      method: 'POST',
      body: JSON.stringify({
        name,
        organizationId: orgId,
        role: 'no-access',
      }),
    });
    const identityId = identity?.identity?.id;
    if (!identityId) {
      throw new Error('Failed to create Infisical machine identity');
    }

    await this.request<unknown>(
      `${this.baseUrl}/api/v1/projects/${encodeURIComponent(
        this.projectId
      )}/memberships/identities/${encodeURIComponent(identityId)}`,
      {
        method: 'POST',
        body: JSON.stringify({ roles: [{ role: 'member' }] }),
      }
    );

    const clientSecretRes = await this.request<InfisicalClientSecretResponse>(
      `${this.baseUrl}/api/v1/auth/universal-auth/identities/${encodeURIComponent(
        identityId
      )}/client-secrets`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    const clientSecret = clientSecretRes?.clientSecret;
    if (!clientSecret) {
      throw new Error('Failed to create Infisical universal auth client secret');
    }

    const configService = getConfigService();
    const configKey = `secrets.infisical.agents.${params.serviceId}`;
    const existing = (await configService.getConfig<Record<string, string>>(configKey)) || {};
    existing[params.vmRole] = identityId;
    await configService.setConfig(configKey, existing);

    return {
      clientId: identityId,
      clientSecret,
      infisicalAddr: this.baseUrl,
    };
  }

  async cleanupAgent(serviceId: string): Promise<void> {
    const configService = getConfigService();
    const configKey = `secrets.infisical.agents.${serviceId}`;
    const agentsConfig = (await configService.getConfig<Record<string, string>>(configKey)) || {};

    for (const [_vmRole, identityId] of Object.entries(agentsConfig)) {
      if (!identityId) continue;
      try {
        await this.request<unknown>(
          `${this.baseUrl}/api/v1/identities/${encodeURIComponent(identityId)}`,
          { method: 'DELETE' }
        );
      } catch {
        /* ignore */
      }
    }

    await configService.deleteConfig(configKey);
  }

  async registerDatabase(params: DatabaseRegistrationParams): Promise<void> {
    const project = await this.request<InfisicalProjectResponse>(
      `${this.baseUrl}/api/v1/projects/${encodeURIComponent(this.projectId)}`
    );
    const projectSlug = project?.project?.slug;
    if (!projectSlug) {
      throw new Error('Infisical project slug is required for dynamic secret registration');
    }

    if (params.dbType === 'postgres') {
      throw new Error('Infisical dynamic secrets for PostgreSQL are not yet supported');
    }

    const serviceName = params.serviceName || 'FREEPDB1';
    const baseName = `homelab-${params.serviceId}`;
    const revocationStatement = `DROP USER "{{username}}" CASCADE`;

    const roles = [
      {
        suffix: 'admin',
        defaultTTL: '1h',
        maxTTL: '24h',
        grants: ['GRANT CONNECT, RESOURCE, DBA TO "{{username}}"'],
      },
      {
        suffix: 'app',
        defaultTTL: '4h',
        maxTTL: '24h',
        grants: [
          'GRANT CONNECT, RESOURCE TO "{{username}}"',
          'ALTER USER "{{username}}" QUOTA UNLIMITED ON USERS',
        ],
      },
      {
        suffix: 'readonly',
        defaultTTL: '1h',
        maxTTL: '8h',
        grants: ['GRANT CONNECT TO "{{username}}"', 'GRANT SELECT ANY TABLE TO "{{username}}"'],
      },
      {
        suffix: 'ords',
        defaultTTL: '8h',
        maxTTL: '24h',
        grants: [
          'GRANT CONNECT, RESOURCE TO "{{username}}"',
          'GRANT CREATE SESSION, ALTER SESSION TO "{{username}}"',
        ],
      },
    ];

    const createdSecrets: string[] = [];

    for (const role of roles) {
      const creationStatement = [
        `CREATE USER "{{username}}" IDENTIFIED BY "{{password}}"`,
        ...role.grants,
      ].join('; ');

      const dynamicSecret = await this.request<{
        dynamicSecret?: { name?: string; slug?: string };
      }>(`${this.baseUrl}/api/v1/dynamic-secrets`, {
        method: 'POST',
        body: JSON.stringify({
          projectSlug,
          environmentSlug: this.environment,
          provider: {
            type: 'sql-database',
            inputs: {
              client: 'oracledb',
              host: params.host,
              port: params.port,
              database: serviceName,
              username: params.adminUsername,
              password: params.adminPassword,
              creationStatement,
              revocationStatement,
            },
          },
          defaultTTL: role.defaultTTL,
          maxTTL: role.maxTTL,
          name: `${baseName}-${role.suffix}`,
        }),
      });

      const dynamicSecretName = dynamicSecret?.dynamicSecret?.name;
      if (!dynamicSecretName) {
        throw new Error(`Failed to create Infisical dynamic secret for ${role.suffix} role`);
      }
      createdSecrets.push(dynamicSecretName);
    }

    // Persist created dynamic secret names for cleanup
    const configService = getConfigService();
    await configService.setConfig(
      `secrets.infisical.dynamicSecrets.${params.serviceId}`,
      createdSecrets
    );
  }

  async unregisterDatabase(serviceId: string, _dbType?: 'oracle' | 'postgres'): Promise<void> {
    const configService = getConfigService();
    const secretNames =
      (await configService.getConfig<string[]>(`secrets.infisical.dynamicSecrets.${serviceId}`)) ||
      [];

    const project = await this.request<InfisicalProjectResponse>(
      `${this.baseUrl}/api/v1/projects/${encodeURIComponent(this.projectId)}`
    );
    const projectSlug = project?.project?.slug;

    for (const name of secretNames) {
      try {
        const params = new URLSearchParams();
        if (projectSlug) params.set('projectSlug', projectSlug);
        params.set('environmentSlug', this.environment);
        await this.request<unknown>(
          `${this.baseUrl}/api/v1/dynamic-secrets/${encodeURIComponent(name)}?${params.toString()}`,
          { method: 'DELETE' }
        );
      } catch {
        /* ignore */
      }
    }

    await configService.deleteConfig(`secrets.infisical.dynamicSecrets.${serviceId}`);
  }

  async getDatabaseCredential(
    _serviceId: string,
    _role: string
  ): Promise<DynamicCredential | null> {
    // Infisical dynamic credentials are rendered on-VM by the agent; the
    // orchestrator does not fetch them directly.
    return null;
  }

  async rotateToken(): Promise<RotateTokenResult> {
    throw new Error('Token rotation is not supported by Infisical backend');
  }
}

// ---------------------------------------------------------------------------
// Bitwarden Secrets Manager backend
// ---------------------------------------------------------------------------

interface BwsSecret {
  id: string;
  key: string;
  value: string;
}

interface BwsListResponse {
  data?: BwsSecret[];
}

class BitwardenSecretsManager implements SecretsManager {
  readonly backend = 'bitwarden';
  readonly capabilities: SecretsManagerCapabilities = {
    databaseEngine: false,
    agentTemplates: false,
    transitEncryption: false,
    tokenRotation: false,
  };
  private baseUrl: string;
  private accessToken: string;
  private organizationId?: string;
  private projectId?: string;

  constructor() {
    this.baseUrl = (process.env.BWS_API_URL || 'https://api.bitwarden.com').replace(/\/+$/, '');
    this.accessToken = process.env.BWS_ACCESS_TOKEN || '';
    this.organizationId = process.env.BWS_ORGANIZATION_ID || '';
    this.projectId = process.env.BWS_PROJECT_ID || '';

    if (!this.accessToken) throw new Error('BWS_ACCESS_TOKEN is required');
  }

  async healthCheck(): Promise<SecretsManagerHealth> {
    try {
      const params = new URLSearchParams();
      if (this.organizationId) params.set('organizationId', this.organizationId);
      if (this.projectId) params.set('projectId', this.projectId);
      params.set('limit', '1');
      const url = `${this.baseUrl}/api/v1/secrets?${params.toString()}`;
      const data = await this.request<BwsListResponse>(url);
      return { healthy: data !== null };
    } catch {
      return { healthy: false };
    }
  }

  private serviceKey(serviceSlug: string, instanceId: string, field: string): string {
    return `services/${serviceSlug}/${instanceId}/${field}`;
  }

  private async request<T>(url: string, init: RequestInit = {}): Promise<T | null> {
    try {
      const response = await fetch(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
          ...((init.headers as Record<string, string>) || {}),
        },
      });
      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`Bitwarden HTTP ${response.status}: ${await response.text()}`);
      }
      return (await response.json()) as T;
    } catch (err) {
      throw new Error(
        `Bitwarden request failed (${url}): ${err instanceof Error ? err.message : err}`
      );
    }
  }

  private async findServiceSecret(
    serviceSlug: string,
    instanceId: string,
    field: string
  ): Promise<BwsSecret | null> {
    const key = this.serviceKey(serviceSlug, instanceId, field);
    const params = new URLSearchParams();
    if (this.organizationId) params.set('organizationId', this.organizationId);
    if (this.projectId) params.set('projectId', this.projectId);
    params.set('search', key);

    const data = await this.request<BwsListResponse>(
      `${this.baseUrl}/api/v1/secrets?${params.toString()}`
    );
    return data?.data?.find((s) => s.key === key) ?? null;
  }

  async readServiceSecrets(
    serviceSlug: string,
    instanceId: string
  ): Promise<Record<string, string> | null> {
    const params = new URLSearchParams();
    if (this.organizationId) params.set('organizationId', this.organizationId);
    if (this.projectId) params.set('projectId', this.projectId);
    params.set('search', `services/${serviceSlug}/${instanceId}/`);

    const data = await this.request<BwsListResponse>(
      `${this.baseUrl}/api/v1/secrets?${params.toString()}`
    );

    const prefix = `services/${serviceSlug}/${instanceId}/`;
    const matches = data?.data?.filter((s) => s.key.startsWith(prefix)) ?? [];
    if (matches.length === 0) return null;

    return matches.reduce<Record<string, string>>((acc, s) => {
      const field = s.key.slice(prefix.length);
      if (field) acc[field] = s.value;
      return acc;
    }, {});
  }

  async writeServiceSecrets(
    serviceSlug: string,
    instanceId: string,
    secrets: Record<string, string>
  ): Promise<void> {
    for (const [field, value] of Object.entries(secrets)) {
      const key = this.serviceKey(serviceSlug, instanceId, field);
      const existing = await this.findServiceSecret(serviceSlug, instanceId, field);

      const body = JSON.stringify({
        key,
        value,
        note: 'homelab-orchestrator service secrets',
        projectIds: this.projectId ? [this.projectId] : [],
        organizationId: this.organizationId,
      });

      if (existing) {
        await this.request<unknown>(`${this.baseUrl}/api/v1/secrets/${existing.id}`, {
          method: 'PUT',
          body,
        });
      } else {
        await this.request<unknown>(`${this.baseUrl}/api/v1/secrets`, { method: 'POST', body });
      }
    }
  }

  async deleteServiceSecrets(serviceSlug: string, instanceId: string): Promise<void> {
    const params = new URLSearchParams();
    if (this.organizationId) params.set('organizationId', this.organizationId);
    if (this.projectId) params.set('projectId', this.projectId);
    params.set('search', `services/${serviceSlug}/${instanceId}/`);

    const data = await this.request<BwsListResponse>(
      `${this.baseUrl}/api/v1/secrets?${params.toString()}`
    );

    const prefix = `services/${serviceSlug}/${instanceId}/`;
    const matches = data?.data?.filter((s) => s.key.startsWith(prefix)) ?? [];

    for (const secret of matches) {
      await this.request<unknown>(`${this.baseUrl}/api/v1/secrets/${secret.id}`, {
        method: 'DELETE',
      });
    }
  }

  async installAgent(params: InstallAgentParams): Promise<void> {
    await params.logger.warn(
      'Bitwarden Secrets Manager does not support on-VM agent templates — skipping agent install'
    );
  }

  async prepareAgentCredentials(
    _params: Pick<InstallAgentParams, 'serviceId' | 'vmRole' | 'vmIp'>
  ): Promise<AgentCredentials | null> {
    return null;
  }

  async cleanupAgent(_serviceId: string): Promise<void> {
    // Bitwarden has no per-service on-VM agent to clean up.
  }

  async registerDatabase(params: DatabaseRegistrationParams): Promise<void> {
    throw new Error(
      `Bitwarden Secrets Manager does not support dynamic database credentials (requested ${params.dbType})`
    );
  }

  async unregisterDatabase(_serviceId: string, _dbType?: 'oracle' | 'postgres'): Promise<void> {
    // Bitwarden has no dynamic database registrations.
  }

  async getDatabaseCredential(
    _serviceId: string,
    _role: string
  ): Promise<DynamicCredential | null> {
    return null;
  }

  async rotateToken(): Promise<RotateTokenResult> {
    throw new Error('Token rotation is not supported by Bitwarden Secrets Manager backend');
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export async function getSecretsManager(): Promise<SecretsManager | null> {
  const backend = (process.env.SECRETS_BACKEND || 'openbao').toLowerCase();

  switch (backend) {
    case 'openbao': {
      const { getOpenBaoClient } = await import('./openbao-factory.js');
      const client = await getOpenBaoClient();
      if (!client) return null;
      return new OpenBaoSecretsManager(client);
    }
    case 'infisical': {
      return new InfisicalSecretsManager();
    }
    case 'bitwarden': {
      return new BitwardenSecretsManager();
    }
    default: {
      const { getOpenBaoClient } = await import('./openbao-factory.js');
      const client = await getOpenBaoClient();
      if (!client) return null;
      return new OpenBaoSecretsManager(client);
    }
  }
}
