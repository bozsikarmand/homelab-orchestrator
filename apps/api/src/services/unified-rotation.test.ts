import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.mock('../repositories/service.js', () => ({
  serviceRepository: { findMany: vi.fn() },
}));

vi.mock('./platform-secrets.js', () => ({
  listPlatformSecrets: vi.fn(),
  rotatePlatformSecret: vi.fn(),
}));

vi.mock('./external-secret-rotation.js', () => ({
  rotateResendApiKey: vi.fn(),
  rotateProxmoxApiToken: vi.fn(),
}));

vi.mock('./secret-rotation.js', () => ({
  getSecretRotationService: vi.fn(),
}));

vi.mock('./config.js', () => ({
  getConfigService: vi.fn(),
}));

import { serviceRepository } from '../repositories/service.js';
import { listPlatformSecrets, rotatePlatformSecret } from './platform-secrets.js';
import { rotateResendApiKey } from './external-secret-rotation.js';
import { getSecretRotationService } from './secret-rotation.js';
import { getConfigService } from './config.js';
import { buildRotationPlan, executeRotationPlan } from './unified-rotation.js';

const findServices = serviceRepository.findMany as unknown as ReturnType<typeof vi.fn>;
const listSecrets = listPlatformSecrets as unknown as ReturnType<typeof vi.fn>;
const rotatePlatform = rotatePlatformSecret as unknown as ReturnType<typeof vi.fn>;
const rotateResend = rotateResendApiKey as unknown as ReturnType<typeof vi.fn>;
const getRotation = getSecretRotationService as unknown as ReturnType<typeof vi.fn>;
const getConfig = getConfigService as unknown as ReturnType<typeof vi.fn>;

const ENV_KEYS = ['SMTP_HOST', 'SMTP_PASS', 'PVE_API_TOKEN', 'PVE_ENDPOINT'];
const savedEnv: Record<string, string | undefined> = {};

function makeLogger() {
  return {
    info: vi.fn().mockResolvedValue(undefined),
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
    progress: vi.fn().mockResolvedValue(undefined),
  };
}

const PLATFORM_SECRETS = [
  { key: 'JWT_SECRET', configured: true, currentPrefix: 'jwt****' },
  { key: 'SMTP_PASS', configured: true, currentPrefix: 'smt****' },
  { key: 'PVE_API_TOKEN', configured: false, currentPrefix: null },
  { key: 'MAXMIND_LICENSE_KEY', configured: true, currentPrefix: 'max****' },
];

describe('unified rotation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PASS;
    delete process.env.PVE_API_TOKEN;
    delete process.env.PVE_ENDPOINT;

    listSecrets.mockResolvedValue(PLATFORM_SECRETS);
    findServices.mockResolvedValue([]);
    getConfig.mockReturnValue({
      getConfig: vi.fn().mockResolvedValue(null),
      setConfig: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  describe('buildRotationPlan', () => {
    it('lists the configured platform secrets', async () => {
      const plan = await buildRotationPlan();
      expect(plan.steps.map((s) => s.id)).toEqual([
        'JWT_SECRET',
        'SMTP_PASS',
        'PVE_API_TOKEN',
        'MAXMIND_LICENSE_KEY',
      ]);
      expect(plan.restartRequired).toBe(true); // every platform secret needs a restart
      const jwt = plan.steps[0];
      expect(jwt).toEqual(
        expect.objectContaining({ name: 'JWT Secret', configured: true, currentPrefix: 'jwt****' })
      );
    });

    it('replaces SMTP_PASS with the Resend rotator when its env is set', async () => {
      process.env.SMTP_HOST = 'smtp.resend.com';
      process.env.SMTP_PASS = 'x';
      const plan = await buildRotationPlan();
      expect(plan.steps.some((s) => s.id === 'SMTP_PASS')).toBe(false);
      const resend = plan.steps.find((s) => s.id === 'RESEND_API_KEY');
      expect(resend).toEqual(
        expect.objectContaining({
          configured: true,
          currentPrefix: 'smt****',
          restartRequired: false,
        })
      );
    });

    it('replaces PVE_API_TOKEN with the Proxmox rotator when its env is set', async () => {
      process.env.PVE_API_TOKEN = 'tok';
      process.env.PVE_ENDPOINT = 'https://pve:8006';
      const plan = await buildRotationPlan();
      expect(plan.steps.some((s) => s.id === 'PVE_API_TOKEN')).toBe(false);
      expect(plan.steps.some((s) => s.id === 'PROXMOX_API_KEY')).toBe(true);
    });

    it('adds the OpenBao root step with a masked token prefix', async () => {
      const getConfigMock = getConfig.mock.results[0];
      const configService = {
        getConfig: vi
          .fn()
          .mockImplementation(async (key: string) =>
            key === 'secrets.openbao' ? { token: 'hvs.abcdefghijklmnopqrstuv' } : null
          ),
        setConfig: vi.fn(),
      };
      getConfig.mockReturnValue(configService);
      const plan = await buildRotationPlan();
      const step = plan.steps.find((s) => s.id === 'OPENBAO_ROOT');
      expect(step).toEqual(
        expect.objectContaining({
          configured: true,
          currentPrefix: 'hvs.****stuv',
          irreversible: true,
        })
      );
    });

    it('shows playit as manual when only running Minecraft services exist', async () => {
      findServices.mockResolvedValue([
        { id: 'svc-1', name: 'mc', ipAddress: '10.0.0.9', catalogSlug: 'game-server' },
      ]);
      const plan = await buildRotationPlan();
      const step = plan.steps.find((s) => s.id === 'PLAYIT_GLOBAL');
      expect(step).toEqual(
        expect.objectContaining({ configured: false, manualInputRequired: true })
      );
    });

    it('reports no restart when only non-restarting steps remain', async () => {
      listSecrets.mockResolvedValue([]);
      process.env.SMTP_HOST = 'smtp.resend.com';
      process.env.SMTP_PASS = 'x';
      const plan = await buildRotationPlan();
      expect(plan.steps.map((s) => s.id)).toEqual(['RESEND_API_KEY']);
      expect(plan.restartRequired).toBe(false);
    });
  });

  describe('executeRotationPlan', () => {
    it('runs a platform step and reports progress', async () => {
      rotatePlatform.mockResolvedValue({ newPrefix: 'new****' });
      const logger = makeLogger();

      const result = await executeRotationPlan(['JWT_SECRET'], { JWT_SECRET: 'v' }, logger);

      expect(rotatePlatform).toHaveBeenCalledWith('JWT_SECRET', 'v');
      expect(result.completedSteps).toEqual([
        { id: 'JWT_SECRET', success: true, newPrefix: 'new****', warnings: [] },
      ]);
      expect(result.failedStep).toBeUndefined();
      expect(logger.progress).toHaveBeenLastCalledWith(100);
    });

    it('stops at the first failing step and reports the error', async () => {
      rotatePlatform.mockRejectedValue(new Error('bao unreachable'));
      const logger = makeLogger();

      const result = await executeRotationPlan(['JWT_SECRET', 'REDIS_PASSWORD'], {}, logger);

      expect(result.completedSteps).toEqual([]);
      expect(result.failedStep?.id).toBe('JWT_SECRET');
      expect(result.error).toBe('bao unreachable');
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('JWT Secret'));
    });

    it('routes RESEND_API_KEY to the external rotator with warnings', async () => {
      rotateResend.mockResolvedValue({ newPrefix: 're****', warnings: ['old key revoked'] });
      const logger = makeLogger();

      const result = await executeRotationPlan(['RESEND_API_KEY'], {}, logger);

      expect(result.completedSteps[0]).toEqual({
        id: 'RESEND_API_KEY',
        success: true,
        newPrefix: 're****',
        warnings: ['old key revoked'],
      });
      expect(logger.warn).toHaveBeenCalledWith('old key revoked');
    });

    it('requires the manual playit value', async () => {
      const logger = makeLogger();
      const result = await executeRotationPlan(['PLAYIT_GLOBAL'], {}, logger);
      expect(result.error).toMatch(/playit.gg secret value is required/);
    });

    it('rotates playit across the running Minecraft VMs and stores it encrypted', async () => {
      findServices.mockResolvedValue([
        {
          id: 'svc-1',
          name: 'mc',
          ipAddress: '10.0.0.9',
          catalogSlug: 'game-server',
          server: { provider: { credentials: { sshJumpHost: 'jump.example.com' } } },
        },
        {
          id: 'svc-2',
          name: 'mc2',
          ipAddress: null,
          catalogSlug: 'game-server',
          server: { provider: { credentials: null } },
        },
      ]);
      const rotateKvSecret = vi.fn().mockResolvedValue(undefined);
      const setConfig = vi.fn().mockResolvedValue(undefined);
      getRotation.mockReturnValue({ rotateKvSecret });
      getConfig.mockReturnValue({ getConfig: vi.fn(), setConfig });
      const logger = makeLogger();

      const result = await executeRotationPlan(
        ['PLAYIT_GLOBAL'],
        { PLAYIT_GLOBAL: 'abcd1234wxyz' },
        logger
      );

      expect(rotateKvSecret).toHaveBeenCalledWith({
        path: 'playit/minecraft',
        key: 'secret_key',
        newValue: 'abcd1234wxyz',
        vmTargets: [
          {
            ipAddress: '10.0.0.9',
            refreshScript: '/home/deploy/.local/bin/update-playit-env.sh',
            serviceName: 'playit',
            jumpHost: 'jump.example.com',
          },
        ],
      });
      expect(setConfig).toHaveBeenCalledWith('playit.secretKey', 'abcd1234wxyz', true);
      expect(result.completedSteps[0].newPrefix).toBe('abcd****wxyz');
    });

    it('rotates the OpenBao root token via the rotation service', async () => {
      const rotateOpenBaoRootToken = vi.fn().mockResolvedValue({ newTokenPrefix: 'hvb.****' });
      getRotation.mockReturnValue({ rotateOpenBaoRootToken });
      const logger = makeLogger();

      const result = await executeRotationPlan(['OPENBAO_ROOT'], {}, logger);

      expect(rotateOpenBaoRootToken).toHaveBeenCalled();
      expect(result.completedSteps[0]).toEqual({
        id: 'OPENBAO_ROOT',
        success: true,
        newPrefix: 'hvb.****',
        warnings: [],
      });
    });
  });
});
