import { serviceRepository } from '../repositories/service.js';
import {
  rotatePlatformSecret,
  listPlatformSecrets,
  type PlatformSecretKey,
} from './platform-secrets.js';
import { rotateResendApiKey, rotateProxmoxApiToken } from './external-secret-rotation.js';
import { getSecretRotationService } from './secret-rotation.js';
import type { JobLogger } from '../jobs/log.js';

export type RotationStepId =
  PlatformSecretKey | 'RESEND_API_KEY' | 'PROXMOX_API_KEY' | 'OPENBAO_ROOT' | 'PLAYIT_GLOBAL';

interface RotationStepMeta {
  name: string;
  type: 'platform' | 'external-api' | 'openbao-root' | 'kv-secret' | 'manual';
  description: string;
  restartRequired: boolean;
  manualInputRequired: boolean;
  irreversible: boolean;
}

export interface RotationStepInfo extends RotationStepMeta {
  id: RotationStepId;
  configured: boolean;
  currentPrefix: string | null;
}

export interface RotationStepResult {
  id: RotationStepId;
  success: boolean;
  newPrefix?: string;
  warnings?: string[];
  error?: string;
}

export interface RotationPlan {
  steps: RotationStepInfo[];
  restartRequired: boolean;
}

export interface RotationExecutionResult {
  completedSteps: RotationStepResult[];
  failedStep?: RotationStepInfo;
  error?: string;
  restartRequired: boolean;
}

const STEP_META: Record<RotationStepId, RotationStepMeta & { dependsOnEnv?: string[] }> = {
  JWT_SECRET: {
    name: 'JWT Secret',
    type: 'platform',
    description: 'Signs bootstrap access tokens. All sessions will be invalidated after restart.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: false,
  },
  CONFIG_ENCRYPTION_KEY: {
    name: 'Config Encryption Key',
    type: 'platform',
    description: 'Local fallback key for encrypting sensitive SystemConfig values.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: false,
  },
  POSTGRES_PASSWORD: {
    name: 'PostgreSQL Password',
    type: 'platform',
    description: 'Password for the orchestrator PostgreSQL user.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: true,
  },
  REDIS_PASSWORD: {
    name: 'Redis Password',
    type: 'platform',
    description: 'Password for the Redis/BullMQ instance.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: false,
  },
  RESTIC_PASSWORD: {
    name: 'Restic Repository Password',
    type: 'platform',
    description: 'Password used to encrypt the restic backup repository.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: true,
  },
  AWS_ACCESS_KEY_ID: {
    name: 'AWS Access Key ID',
    type: 'platform',
    description: 'Access key ID for S3/MinIO backup storage.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: false,
  },
  AWS_SECRET_ACCESS_KEY: {
    name: 'AWS Secret Access Key',
    type: 'platform',
    description: 'Secret access key for S3/MinIO backup storage.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: false,
  },
  STRIPE_SECRET_KEY: {
    name: 'Stripe Secret Key',
    type: 'platform',
    description: 'Stripe API secret key used for billing operations.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: false,
  },
  STRIPE_WEBHOOK_SECRET: {
    name: 'Stripe Webhook Secret',
    type: 'platform',
    description: 'Stripe webhook endpoint secret.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: false,
  },
  LICENSE_SECRET: {
    name: 'License Signing Secret',
    type: 'platform',
    description: 'Shared secret used to sign and validate license payloads.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: false,
  },
  SMTP_PASS: {
    name: 'SMTP Password',
    type: 'platform',
    description: 'Password / API key for the SMTP provider.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: false,
  },
  PVE_API_TOKEN: {
    name: 'Proxmox VE API Token',
    type: 'platform',
    description: 'Proxmox VE API token used for VM provisioning.',
    restartRequired: true,
    manualInputRequired: false,
    irreversible: false,
  },
  MAXMIND_LICENSE_KEY: {
    name: 'MaxMind License Key',
    type: 'manual',
    description: 'MaxMind GeoLite2 license key for the weekly GeoIP refresh job.',
    restartRequired: true,
    manualInputRequired: true,
    irreversible: false,
  },
  RESEND_API_KEY: {
    name: 'Resend API Key',
    type: 'external-api',
    description: 'Creates a new Resend API key and revokes the old one.',
    restartRequired: false,
    manualInputRequired: false,
    irreversible: false,
    dependsOnEnv: ['SMTP_HOST', 'SMTP_PASS'],
  },
  PROXMOX_API_KEY: {
    name: 'Proxmox VE API Token',
    type: 'external-api',
    description: 'Rotates the Proxmox VE API token secret via the Proxmox API.',
    restartRequired: false,
    manualInputRequired: false,
    irreversible: false,
    dependsOnEnv: ['PVE_API_TOKEN', 'PVE_ENDPOINT'],
  },
  OPENBAO_ROOT: {
    name: 'OpenBao Root Token',
    type: 'openbao-root',
    description: 'Rotates the OpenBao root token stored in SystemConfig.',
    restartRequired: false,
    manualInputRequired: false,
    irreversible: true,
  },
  PLAYIT_GLOBAL: {
    name: 'playit.gg Minecraft Secret',
    type: 'kv-secret',
    description: 'Updates the playit.gg secret in OpenBao KV and refreshes running Minecraft VMs.',
    restartRequired: false,
    manualInputRequired: true,
    irreversible: false,
  },
};

function isPlatformSecret(id: RotationStepId): id is PlatformSecretKey {
  return (
    id !== 'RESEND_API_KEY' &&
    id !== 'PROXMOX_API_KEY' &&
    id !== 'OPENBAO_ROOT' &&
    id !== 'PLAYIT_GLOBAL'
  );
}

function isConfigured(envKeys: string[]): boolean {
  return envKeys.every((key) => {
    const value = process.env[key];
    return value !== undefined && value.length > 0;
  });
}

export async function buildRotationPlan(): Promise<RotationPlan> {
  const platformSecrets = await listPlatformSecrets();
  const platformMap = new Map(platformSecrets.map((s) => [s.key, s]));
  const steps: RotationStepInfo[] = [];

  // Platform secrets: include all that are configured, except SMTP_PASS and PVE_API_TOKEN
  // when their external rotator is active.
  const resendActive = isConfigured(STEP_META.RESEND_API_KEY.dependsOnEnv!);
  const proxmoxActive = isConfigured(STEP_META.PROXMOX_API_KEY.dependsOnEnv!);

  for (const secret of platformSecrets) {
    if (secret.key === 'SMTP_PASS' && resendActive) continue;
    if (secret.key === 'PVE_API_TOKEN' && proxmoxActive) continue;
    const meta = STEP_META[secret.key];
    steps.push({
      id: secret.key,
      ...meta,
      configured: secret.configured,
      currentPrefix: secret.currentPrefix,
    });
  }

  // External API rotators
  if (resendActive) {
    const smtp = platformMap.get('SMTP_PASS');
    steps.push({
      id: 'RESEND_API_KEY',
      ...STEP_META.RESEND_API_KEY,
      configured: smtp?.configured ?? false,
      currentPrefix: smtp?.currentPrefix ?? null,
    });
  }
  if (proxmoxActive) {
    const pve = platformMap.get('PVE_API_TOKEN');
    steps.push({
      id: 'PROXMOX_API_KEY',
      ...STEP_META.PROXMOX_API_KEY,
      configured: pve?.configured ?? false,
      currentPrefix: pve?.currentPrefix ?? null,
    });
  }

  // OpenBao root
  const { getConfigService } = await import('./config.js');
  const configService = getConfigService();
  const openbaoConfig = await configService.getConfig<{ token?: string }>('secrets.openbao');
  if (openbaoConfig?.token) {
    steps.push({
      id: 'OPENBAO_ROOT',
      ...STEP_META.OPENBAO_ROOT,
      configured: true,
      currentPrefix:
        openbaoConfig.token.length > 8
          ? `${openbaoConfig.token.slice(0, 4)}****${openbaoConfig.token.slice(-4)}`
          : '****',
    });
  }

  // playit.gg
  const minecraftServices = await serviceRepository.findMany({
    where: {
      status: 'RUNNING',
      OR: [
        { catalogSlug: 'game-server' },
        { catalogSlug: 'imported-vm', config: { path: ['service_type'], equals: 'minecraft' } },
      ],
    },
    select: { id: true, name: true, ipAddress: true },
  });

  // Always show playit as a manual target if it is configured somewhere.
  const playitSecret = await configService.getConfig<string>('playit.secretKey');
  const playitConfigured = playitSecret != null || minecraftServices.length > 0;
  if (playitConfigured) {
    steps.push({
      id: 'PLAYIT_GLOBAL',
      ...STEP_META.PLAYIT_GLOBAL,
      configured: playitSecret != null,
      currentPrefix:
        playitSecret && playitSecret.length > 8
          ? `${playitSecret.slice(0, 4)}****${playitSecret.slice(-4)}`
          : null,
    });
  }

  const restartRequired = steps.some((s) => s.restartRequired);

  return { steps, restartRequired };
}

/**
 * Execute a unified rotation plan step-by-step.
 *
 * The caller is responsible for creating and tracking a job. This function only
 * performs the work and logs progress.
 */
export async function executeRotationPlan(
  stepIds: RotationStepId[],
  manualValues: Record<string, string>,
  logger: JobLogger
): Promise<RotationExecutionResult> {
  const completedSteps: RotationStepResult[] = [];
  const total = stepIds.length;
  const restartRequired = stepIds.some((id) => STEP_META[id].restartRequired);

  for (let i = 0; i < total; i++) {
    const id = stepIds[i];
    const meta = STEP_META[id];
    const progress = Math.round(((i + 0.5) / total) * 100);

    await logger.info(`Starting rotation step ${i + 1}/${total}: ${meta.name}`);
    await logger.progress(progress);

    try {
      const result = await executeStep(id, manualValues, logger);
      completedSteps.push({ id, success: true, ...result });
      await logger.info(`Completed rotation step: ${meta.name}`);

      for (const warning of result.warnings ?? []) {
        await logger.warn(warning);
      }
    } catch (err: any) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      await logger.error(`Rotation step failed: ${meta.name}: ${errorMessage}`);
      return {
        completedSteps,
        failedStep: { id, ...meta, configured: false, currentPrefix: null },
        error: errorMessage,
        restartRequired,
      };
    }
  }

  await logger.progress(100);
  return { completedSteps, restartRequired };
}

async function executeStep(
  id: RotationStepId,
  manualValues: Record<string, string>,
  _logger: JobLogger
): Promise<{ newPrefix?: string; warnings: string[] }> {
  if (isPlatformSecret(id)) {
    const newValue = manualValues[id];
    const result = await rotatePlatformSecret(id, newValue);
    return { newPrefix: result.newPrefix, warnings: [] };
  }

  if (id === 'RESEND_API_KEY') {
    const result = await rotateResendApiKey();
    return { newPrefix: result.newPrefix, warnings: result.warnings };
  }

  if (id === 'PROXMOX_API_KEY') {
    const result = await rotateProxmoxApiToken();
    return { newPrefix: result.newPrefix, warnings: result.warnings };
  }

  if (id === 'OPENBAO_ROOT') {
    const rotation = getSecretRotationService();
    const result = await rotation.rotateOpenBaoRootToken();
    return { newPrefix: result.newTokenPrefix, warnings: [] };
  }

  if (id === 'PLAYIT_GLOBAL') {
    const newValue = manualValues['PLAYIT_GLOBAL'];
    if (!newValue) {
      throw new Error('playit.gg secret value is required for rotation');
    }

    const minecraftServices = await serviceRepository.findMany({
      where: {
        status: 'RUNNING',
        OR: [
          { catalogSlug: 'game-server' },
          { catalogSlug: 'imported-vm', config: { path: ['service_type'], equals: 'minecraft' } },
        ],
      },
      include: { server: { include: { provider: true } } },
    });

    const vmTargets = minecraftServices
      .filter((s) => s.ipAddress)
      .map((s) => {
        const providerCreds = s.server.provider.credentials as Record<string, unknown> | null;
        return {
          ipAddress: s.ipAddress!,
          refreshScript: '/home/deploy/.local/bin/update-playit-env.sh',
          serviceName: 'playit',
          jumpHost: providerCreds?.sshJumpHost ? String(providerCreds.sshJumpHost) : undefined,
        };
      });

    const rotation = getSecretRotationService();
    await rotation.rotateKvSecret({
      path: 'playit/minecraft',
      key: 'secret_key',
      newValue,
      vmTargets,
    });

    const { getConfigService } = await import('./config.js');
    const configService = getConfigService();
    await configService.setConfig('playit.secretKey', newValue, true);

    return { newPrefix: `${newValue.slice(0, 4)}****${newValue.slice(-4)}`, warnings: [] };
  }

  throw new Error(`Unknown rotation step: ${id}`);
}
