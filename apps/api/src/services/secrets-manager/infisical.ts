// Infisical secrets backend: REST API client for service secrets and
// on-VM agent identities.
import { readFileSync } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getConfigService } from '../config.js';
import type { JobLogger } from '../../jobs/log.js';
import type {
  AgentCredentials,
  AgentTemplate,
  DatabaseRegistrationParams,
  DynamicCredential,
  InstallAgentParams,
  RotateTokenResult,
  SecretsManager,
  SecretsManagerCapabilities,
  SecretsManagerHealth,
} from './types.js';

const execFileAsync = promisify(execFile);

// Checksum-verified CLI install (same policy as the k3s provisioning fix,
// 2026-09-28 audit): release tarball + sha256 from the GitHub release assets.
// Bump both the version and, if the asset naming scheme changes, the URL.
const INFISICAL_CLI_VERSION = '0.43.137';
const INFISICAL_CLI_TARBALL = `cli_${INFISICAL_CLI_VERSION}_linux_amd64.tar.gz`;
const INFISICAL_CLI_RELEASE_URL = `https://github.com/Infisical/cli/releases/download/v${INFISICAL_CLI_VERSION}`;
const INFISICAL_CLI_INSTALL_CMD = [
  'set -e;',
  `TMP=$(mktemp -d) && cd "$TMP";`,
  `curl -fsSL -O ${INFISICAL_CLI_RELEASE_URL}/${INFISICAL_CLI_TARBALL} -O ${INFISICAL_CLI_RELEASE_URL}/checksums.txt;`,
  `grep " ${INFISICAL_CLI_TARBALL}$" checksums.txt | sha256sum -c -;`,
  `tar -xzf ${INFISICAL_CLI_TARBALL};`,
  'sudo install -m 0755 infisical /usr/local/bin/infisical;',
  'rm -rf "$TMP"',
].join(' ');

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

export class InfisicalSecretsManager implements SecretsManager {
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

    // Install official Infisical CLI (checksum-verified release binary).
    await execFileAsync('ssh', [...params.sshArgs, target, INFISICAL_CLI_INSTALL_CMD], {
      timeout: 120000,
    });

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
