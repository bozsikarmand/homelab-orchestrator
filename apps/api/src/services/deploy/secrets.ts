/**
 * OpenBao secret management for deploy engine.
 * Handles Database Engine registration and OpenBao Agent installation.
 */

import { serviceRepository } from '../../repositories/service.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { Service, Provider } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import type { EphemeralKeyPair } from '../ssh-keygen.js';
import { getOpenBaoClient } from '../openbao.js';
import { getSecretsManager } from '../secrets-manager.js';
import { getOpenBaoDatabaseService } from '../openbao-database.js';
import { JobLogger } from '../../jobs/log.js';
import { buildSshArgs, resolveProviderKeyPath } from './ssh.js';
import * as path from 'path';

const execFileAsync = promisify(execFile);

/**
 * Register the deployed database with OpenBao Database Secret Engine.
 * Enables dynamic credential generation and root password rotation.
 * Only applies to services that have an oracle_sys_password variable.
 */
export async function registerWithDatabaseEngine(
  service: Service,
  definition: ServiceDefinition,
  tfvars: Record<string, unknown>,
  outputs: Record<string, unknown>,
  logger: JobLogger
): Promise<void> {
  const hasOracleDb = (definition.variables ?? []).some((v) => v.name === 'oracle_sys_password');
  if (!hasOracleDb) return;

  const secretsMgr = await getSecretsManager();
  if (!secretsMgr?.capabilities.databaseEngine) {
    await logger.info(
      `Secrets backend ${secretsMgr?.backend ?? 'none'} does not support dynamic database credentials — skipping DB registration`
    );
    return;
  }

  const dbService = await getOpenBaoDatabaseService();
  if (!dbService) {
    await logger.info('OpenBao Database Engine not available — skipping DB registration');
    return;
  }

  try {
    const dbIpOutput = outputs['db_vm_ip'] ?? outputs['vm_ip'];
    const dbIp = dbIpOutput
      ? typeof dbIpOutput === 'object'
        ? ((dbIpOutput as Record<string, unknown>).value as string)
        : String(dbIpOutput)
      : null;

    if (!dbIp) {
      await logger.warn('No DB IP in terraform outputs — skipping Database Engine registration');
      return;
    }

    const host = dbIp.includes('/') ? dbIp.split('/')[0] : dbIp;
    const sysPassword = String(tfvars['oracle_sys_password'] || '');
    if (!sysPassword) {
      await logger.warn('No SYS password available — skipping Database Engine registration');
      return;
    }

    const oracleVersion = String(tfvars['oracle_version'] || '26ai');
    const serviceName = oracleVersion === '19c' ? 'XEPDB1' : 'FREEPDB1';

    await logger.info(
      `Registering Oracle DB (${host}:1521/${serviceName}) with OpenBao Database Engine...`
    );

    await dbService.registerOracleDb({
      serviceId: service.id,
      host,
      port: 1521,
      serviceName,
      sysPassword,
    });

    await logger.info('Oracle DB registered with Database Engine — dynamic credentials available');

    try {
      await dbService.rotateRootCredentials(`svc-${service.id}-oracle`);
      await logger.info('SYS root password rotated — original password invalidated');
    } catch (err: any) {
      await logger.warn(`Root rotation failed (non-critical): ${err.message}`);
    }
  } catch (err: any) {
    await logger.warn(`Database Engine registration failed (non-critical): ${err.message}`);
  }
}

/**
 * Install OpenBao Agent on deployed VMs for automatic secret templating.
 * Creates per-VM AppRoles and runs install/configure scripts via SSH.
 *
 * If the service definition declares `openbaoAgentTemplates`, each entry
 * matching the VM's role is rendered into agent.hcl as a template stanza
 * so the agent will materialize the corresponding secret value into a
 * local file on the VM. See ServiceDefinition.openbaoAgentTemplates.
 */
export async function installOpenBaoAgent(
  service: Service,
  outputs: Record<string, unknown>,
  ephemeralKeys: Map<string, EphemeralKeyPair>,
  provider: Provider,
  logger: JobLogger,
  serviceDefinition?: ServiceDefinition
): Promise<void> {
  const secretsMgr = await getSecretsManager();
  if (!secretsMgr?.capabilities.agentTemplates) {
    await logger.info(
      `Secrets backend ${secretsMgr?.backend ?? 'none'} does not support on-VM agent templates — skipping agent install`
    );
    return;
  }

  const bao = await getOpenBaoClient();
  if (!bao) return;

  const health = await bao.healthCheck();
  if (!health.healthy) return;
  const baoVersion = health.version || '2.5.1';

  const openbaoService = await serviceRepository.findFirst({
    where: { catalogSlug: 'openbao', status: 'RUNNING' },
    select: { outputs: true, ipAddress: true },
  });
  if (!openbaoService) {
    await logger.info('No running OpenBao service found — skipping Agent install');
    return;
  }

  const baoOutputs = openbaoService.outputs as Record<string, unknown> | null;
  const apiAddrOutput = baoOutputs?.api_addr;
  const openbaoAddr =
    (typeof apiAddrOutput === 'object' && apiAddrOutput !== null
      ? (apiAddrOutput as Record<string, unknown>).value
      : apiAddrOutput) ??
    (openbaoService.ipAddress ? `https://${openbaoService.ipAddress}:8200` : null);
  if (!openbaoAddr) return;

  const creds = provider.credentials as Record<string, unknown>;

  // Determine which VMs to install the agent on
  const vmEntries: Array<{ role: string; ip: string; keyPath: string }> = [];

  for (const [prefix, key] of ephemeralKeys) {
    if (!prefix) continue;
    const ipKey = `${prefix}_vm_ip`;
    const ipOutput = outputs[ipKey];
    if (ipOutput) {
      const ip =
        typeof ipOutput === 'object'
          ? ((ipOutput as Record<string, unknown>).value as string)
          : String(ipOutput);
      const stripped = ip.includes('/') ? ip.split('/')[0] : ip;
      vmEntries.push({ role: prefix, ip: stripped, keyPath: key.privateKeyPath });
    }
  }

  // Single-VM fallback
  if (vmEntries.length === 0 && ephemeralKeys.has('')) {
    const ipOutput = outputs['vm_ip'] ?? outputs['ip_address'];
    if (ipOutput) {
      const ip =
        typeof ipOutput === 'object'
          ? ((ipOutput as Record<string, unknown>).value as string)
          : String(ipOutput);
      const stripped = ip.includes('/') ? ip.split('/')[0] : ip;
      vmEntries.push({ role: 'app', ip: stripped, keyPath: ephemeralKeys.get('')!.privateKeyPath });
    }
  }

  for (const vm of vmEntries) {
    try {
      await logger.info(`Installing OpenBao Agent on ${vm.role} VM (${vm.ip})...`);

      const appRole = await bao.createVmAppRole({
        serviceId: service.id,
        vmRole: vm.role as 'db' | 'web' | 'proxy' | 'app',
        vmIp: vm.ip,
      });

      const dbJumpHost = creds.sshJumpHost ? String(creds.sshJumpHost) : undefined;
      const dbProviderKey = await resolveProviderKeyPath(path.dirname(vm.keyPath));
      const sshBase = buildSshArgs(vm.keyPath, dbJumpHost, dbProviderKey);

      const target = `deploy@${vm.ip}`;

      // Install agent binary
      await execFileAsync(
        'ssh',
        [
          ...sshBase,
          target,
          `curl -fSL https://github.com/openbao/openbao/releases/download/v${baoVersion}/bao_${baoVersion}_Linux_x86_64.tar.gz | sudo tar xz -C /usr/local/bin bao && sudo chmod 755 /usr/local/bin/bao`,
        ],
        { timeout: 120000 }
      );

      // Create agent user and directories
      await execFileAsync(
        'ssh',
        [
          ...sshBase,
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
          ...sshBase,
          target,
          `sudo tee /etc/openbao-agent/role-id > /dev/null <<'ROLE'\n${appRole.roleId}\nROLE\n` +
            `sudo tee /etc/openbao-agent/secret-id > /dev/null <<'SECRET'\n${appRole.secretId}\nSECRET\n` +
            'sudo chmod 600 /etc/openbao-agent/role-id /etc/openbao-agent/secret-id && ' +
            'sudo chown openbao-agent:openbao-agent /etc/openbao-agent/role-id /etc/openbao-agent/secret-id',
        ],
        { timeout: 15000 }
      );

      // Write agent.hcl config.
      //
      // The token sink lives under /var/lib/openbao-agent (NOT /etc) because
      // the systemd unit below sets ProtectSystem=full, which makes /etc
      // read-only for the service. The agent's atomic-write of the token
      // does an open(O_CREAT) on a temp file in the sink's directory, so a
      // sink under /etc fails with EROFS and the service crash-loops.
      // role-id and secret-id stay in /etc because they're read-only inputs.
      //
      // No pid_file directive — the openbao-agent user can't write to
      // /var/run (root-owned, 755), and systemd already tracks the PID
      // for a Type=simple unit, so the directive is unnecessary anyway.
      const tlsSkipVerify = process.env.OPENBAO_TLS_SKIP_VERIFY === 'true';
      const openbaoCaCert = process.env.OPENBAO_CA_CERT_PATH;
      const tlsConfig = openbaoCaCert
        ? `  ca_cert = "${openbaoCaCert}"`
        : tlsSkipVerify
          ? '  tls_skip_verify = true'
          : '  tls_skip_verify = false';

      const agentHcl = `vault {
  address = "${openbaoAddr}"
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

      await execFileAsync(
        'ssh',
        [
          ...sshBase,
          target,
          `sudo tee /etc/openbao-agent/agent.hcl > /dev/null <<'EOHCL'\n${agentHcl}\nEOHCL\n` +
            'sudo chmod 640 /etc/openbao-agent/agent.hcl && ' +
            'sudo chown openbao-agent:openbao-agent /etc/openbao-agent/agent.hcl',
        ],
        { timeout: 15000 }
      );

      // Register openbao agent templates declared by the service definition.
      // Each entry maps to a `template { ... }` block in agent.hcl plus a
      // matching .tpl file under /etc/openbao-agent/templates/. The agent
      // renders them on first launch and re-renders whenever the underlying
      // KV secret changes — application code reads a local file, never has
      // to talk to OpenBao directly, and rotation is transparent.
      const templates = (serviceDefinition?.openbaoAgentTemplates ?? []).filter(
        (t) => t.vmRole === vm.role
      );
      if (templates.length > 0) {
        await execFileAsync(
          'ssh',
          [
            ...sshBase,
            target,
            'sudo mkdir -p /etc/openbao-agent/templates && ' +
              'sudo chown openbao-agent:openbao-agent /etc/openbao-agent/templates',
          ],
          { timeout: 15000 }
        );

        // KV path for THIS service. Matches writeServiceSecrets() so the
        // catalog author doesn't have to think about path layout.
        const secretPath = `secret/data/services/${service.catalogSlug}/${service.id}`;

        for (const tpl of templates) {
          const tplContent = `{{ with secret "${secretPath}" }}{{ .Data.data.${tpl.field} }}{{ end }}`;
          const stanza = `\ntemplate {\n  source      = "/etc/openbao-agent/templates/${tpl.name}.tpl"\n  destination = "${tpl.destination}"\n  perms       = "${tpl.perms ?? '0640'}"\n}\n`;

          await execFileAsync(
            'ssh',
            [
              ...sshBase,
              target,
              `sudo tee /etc/openbao-agent/templates/${tpl.name}.tpl > /dev/null <<'EOTPL'\n${tplContent}\nEOTPL\n` +
                `sudo chown openbao-agent:openbao-agent /etc/openbao-agent/templates/${tpl.name}.tpl && ` +
                `sudo tee -a /etc/openbao-agent/agent.hcl > /dev/null <<'EOSTANZA'${stanza}EOSTANZA`,
            ],
            { timeout: 15000 }
          );

          await logger.info(`Registered OpenBao Agent template ${tpl.name} -> ${tpl.destination}`);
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
          ...sshBase,
          target,
          `sudo tee /etc/systemd/system/openbao-agent.service > /dev/null <<'EOUNIT'\n${serviceUnit}\nEOUNIT\n` +
            'sudo systemctl daemon-reload && sudo systemctl enable --now openbao-agent',
        ],
        { timeout: 30000 }
      );

      // Set Linux ACLs on the rendered/ directory so well-known service
      // accounts (oracle, postgres, mysql) can read whatever templates the
      // agent renders. The default ACL applies to any new file dropped in,
      // so per-template chowns aren't needed. Whichever of these users
      // doesn't exist on the VM is silently skipped (`|| true`). On a DB VM
      // this is the difference between Oracle being able to UTL_FILE.FOPEN
      // a rendered secret vs. needing a manual setfacl after every deploy.
      if (vm.role === 'db' || vm.role === 'app') {
        await execFileAsync(
          'ssh',
          [
            ...sshBase,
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

      await logger.info(`OpenBao Agent installed on ${vm.role} VM (${vm.ip})`);
    } catch (err: any) {
      await logger.warn(
        `OpenBao Agent install failed on ${vm.role} VM (non-critical): ${err.message}`
      );
    }
  }
}
