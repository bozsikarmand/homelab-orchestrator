// OpenBao secrets backend: KV service secrets, on-VM agent credentials,
// dynamic database registration and agent install over SSH.
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { OpenBaoClient } from '../openbao.js';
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

export class OpenBaoSecretsManager implements SecretsManager {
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

    const { serviceRepository } = await import('../../repositories/service.js');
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
    const { getOpenBaoDatabaseService } = await import('../openbao-database.js');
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
    const { getOpenBaoDatabaseService } = await import('../openbao-database.js');
    const dbService = await getOpenBaoDatabaseService();
    if (!dbService) return;
    await dbService.unregisterService(serviceId);
  }

  async getDatabaseCredential(serviceId: string, role: string): Promise<DynamicCredential | null> {
    const { getOpenBaoDatabaseService } = await import('../openbao-database.js');
    const dbService = await getOpenBaoDatabaseService();
    if (!dbService) return null;
    try {
      return await dbService.getCredentials(role);
    } catch {
      return null;
    }
  }

  async rotateToken(): Promise<RotateTokenResult> {
    const { getSecretRotationService } = await import('../secret-rotation.js');
    return getSecretRotationService().rotateOpenBaoRootToken();
  }
}
