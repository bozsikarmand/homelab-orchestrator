import { serviceRepository } from '../repositories/service.js';
import { logger } from '../lib/logger.js';
import { getOpenBaoClient } from './openbao-factory.js';
import { getConfigService } from './config.js';
import { getOpenBaoDatabaseService } from './openbao-database.js';
import { buildSshArgs, resolveProviderKeyPath, sshExec } from './deploy/ssh.js';

export interface VmTarget {
  ipAddress: string;
  refreshScript?: string;
  serviceName?: string;
  jumpHost?: string;
}

export interface RotateKvSecretParams {
  path: string;
  key: string;
  newValue: string;
  jumpHost?: string;
  vmTargets?: VmTarget[];
}

export interface RotateServiceTokenParams {
  policyName: string;
  displayName: string;
  ttl?: string;
  jumpHost?: string;
  vmTargets: Array<VmTarget & { tokenFilePath: string }>;
}

/**
 * Central service for rotating secrets and tokens stored in OpenBao or
 * propagated to VMs.  It only performs the rotation logic; callers are
 * responsible for running it inside a job and reporting progress.
 */
export class SecretRotationService {
  /**
   * Rotate the OpenBao token used by the orchestrator.
   * The orchestrator no longer holds the root token; this rotates the
   * long-lived orchestrator-scoped token.
   */
  async rotateOpenBaoRootToken(): Promise<{ newTokenPrefix: string }> {
    const configService = getConfigService();
    const config = await configService.getConfig<{ url: string; token: string }>('secrets.openbao');
    if (!config?.token) {
      throw new Error('OpenBao token is not configured');
    }

    const oldToken = config.token;
    const bao = await getOpenBaoClient();
    if (!bao) {
      throw new Error('OpenBao client is not available');
    }

    const health = await bao.healthCheck();
    if (!health.healthy) {
      throw new Error('OpenBao is not healthy');
    }

    // 1. Create a new orchestrator-scoped token using the current one.
    const newToken = await bao.createServiceToken(
      ['homelab-orchestrator'],
      'homelab-orchestrator-rotated',
      '8760h'
    );

    // 2. Verify the new token works.
    const { OpenBaoClient } = await import('./openbao.js');
    const newConfig = { ...config, token: newToken };
    const newClient = new OpenBaoClient(newConfig);
    const newHealth = await newClient.healthCheck();
    if (!newHealth.healthy) {
      try {
        await bao.revokeToken(newToken);
      } catch {
        /* ignore */
      }
      throw new Error('Newly created OpenBao orchestrator token is not valid');
    }

    // 3. Persist the new token in system_config.
    await configService.setConfig('secrets.openbao', newConfig, true);

    // 4. Revoke the old token using the new one.
    try {
      await newClient.revokeToken(oldToken);
    } catch (err: any) {
      logger.error('Failed to revoke old OpenBao orchestrator token:', err.message);
    }

    return { newTokenPrefix: `${newToken.slice(0, 8)}...` };
  }

  /**
   * Rotate a secret stored in OpenBao KV and optionally refresh it on VMs.
   */
  async rotateKvSecret(params: RotateKvSecretParams): Promise<void> {
    const bao = await getOpenBaoClient();
    if (!bao) {
      throw new Error('OpenBao client is not available');
    }

    const existing = await bao.readKv(params.path);
    const updated = { ...(existing ?? {}), [params.key]: params.newValue };
    await bao.writeKv(params.path, updated);

    if (params.vmTargets && params.vmTargets.length > 0) {
      for (const target of params.vmTargets) {
        if (target.refreshScript) {
          await this.runVmCommand(
            target.ipAddress,
            target.refreshScript,
            target.serviceName,
            target.jumpHost ?? params.jumpHost
          );
        }
      }
    }
  }

  /**
   * Rotate an OpenBao service token and push the new token to VMs.
   */
  async rotateOpenBaoServiceToken(
    params: RotateServiceTokenParams
  ): Promise<{ newTokenPrefix: string }> {
    const bao = await getOpenBaoClient();
    if (!bao) {
      throw new Error('OpenBao client is not available');
    }

    // 1. Create new token.
    const newToken = await bao.createServiceToken(
      [params.policyName],
      params.displayName,
      params.ttl
    );

    // 2. Push to VMs and refresh.
    for (const target of params.vmTargets) {
      const jumpHost = target.jumpHost ?? params.jumpHost;
      await this.writeFileOnVm(target.ipAddress, target.tokenFilePath, newToken, 0o600, jumpHost);
      if (target.refreshScript) {
        await this.runVmCommand(
          target.ipAddress,
          target.refreshScript,
          target.serviceName,
          jumpHost
        );
      }
    }

    // Note: we cannot revoke the old token here because we don't know its
    // value. Callers that do can revoke it afterwards via OpenBaoClient.
    return { newTokenPrefix: `${newToken.slice(0, 8)}...` };
  }

  /**
   * Rotate the root credentials of a database connection via the Database
   * Secret Engine.  This is a thin wrapper around the existing logic so it
   * lives next to the other rotation helpers.
   */
  async rotateDatabaseRoot(serviceId: string): Promise<void> {
    const dbService = await getOpenBaoDatabaseService();
    if (!dbService) {
      throw new Error('OpenBao Database Secret Engine is not available');
    }

    const oracleConn = `svc-${serviceId}-oracle`;
    const pgConn = `svc-${serviceId}-postgres`;

    let rotated = false;
    try {
      await dbService.rotateRootCredentials(oracleConn);
      rotated = true;
    } catch {
      /* not Oracle */
    }

    if (!rotated) {
      try {
        await dbService.rotateRootCredentials(pgConn);
        rotated = true;
      } catch {
        /* not PostgreSQL */
      }
    }

    if (!rotated) {
      throw new Error(
        'No Database Engine connection registered for this service. ' +
          'Register the database with OpenBao Database Engine first.'
      );
    }
  }

  /**
   * Resolve the SSH jump host for a service's provider if configured.
   */
  async resolveJumpHost(serviceId: string): Promise<string | undefined> {
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      include: { server: { include: { provider: true } } },
    });
    if (!service) return undefined;

    const creds = service.server.provider.credentials as Record<string, unknown> | null;
    const jumpHost = creds?.sshJumpHost ? String(creds.sshJumpHost) : undefined;
    return jumpHost;
  }

  private async runVmCommand(
    ipAddress: string,
    command: string,
    serviceName?: string,
    jumpHost?: string
  ): Promise<void> {
    const args = await this.buildVmSshArgs(jumpHost);
    const ip = ipAddress.includes('/') ? ipAddress.split('/')[0] : ipAddress;
    const restart = serviceName ? `sudo systemctl restart ${serviceName}` : '';
    const fullCommand = command ? `${command}${restart ? ` && ${restart}` : ''}` : restart;
    if (!fullCommand) return;
    const { stdout, stderr } = await sshExec(args, `deploy@${ip}`, fullCommand, { timeout: 60000 });
    if (stderr.trim()) {
      logger.warn(
        `VM refresh stderr on ${ip}${serviceName ? ` (${serviceName})` : ''}:`,
        stderr.trim()
      );
    }
    if (stdout.trim()) {
      logger.info(
        `VM refresh stdout on ${ip}${serviceName ? ` (${serviceName})` : ''}:`,
        stdout.trim()
      );
    }
  }

  private async writeFileOnVm(
    ipAddress: string,
    filePath: string,
    content: string,
    mode: number,
    jumpHost?: string
  ): Promise<void> {
    const args = await this.buildVmSshArgs(jumpHost);
    const ip = ipAddress.includes('/') ? ipAddress.split('/')[0] : ipAddress;
    // Write file atomically via a heredoc through SSH.  The content is encoded
    // in base64 to avoid shell escaping issues.
    const b64 = Buffer.from(content, 'utf8').toString('base64');
    const command = `umask 077 && mkdir -p "$(dirname '${filePath}')" && printf '%s' '${b64}' | base64 -d > '${filePath}' && chmod ${mode.toString(8)} '${filePath}'`;
    await sshExec(args, `deploy@${ip}`, command, { timeout: 30000 });
  }

  private async buildVmSshArgs(jumpHost?: string): Promise<string[]> {
    const providerKey = await resolveProviderKeyPath();
    // The same key is used for the VM deploy user and the jump host in this
    // environment.  If a deployment uses ephemeral VM keys, this must be
    // extended to look up the stored key for that VM.
    return buildSshArgs(providerKey, jumpHost, providerKey);
  }
}

let secretRotationService: SecretRotationService | null = null;

export function getSecretRotationService(): SecretRotationService {
  if (!secretRotationService) {
    secretRotationService = new SecretRotationService();
  }
  return secretRotationService;
}
