import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    $executeRawUnsafe: vi.fn().mockResolvedValue(1),
    systemConfig: {
      upsert: vi.fn().mockResolvedValue({}),
    },
  },
}));

vi.mock('../lib/docker-secrets.js', () => ({
  readPlatformDockerSecret: vi.fn(),
  writePlatformDockerSecret: vi.fn().mockReturnValue(true),
}));

vi.mock('./config.js', () => ({
  encryptAsync: vi.fn(async (v: string) => `enc:${v}`),
  decryptAsync: vi.fn(),
  getConfigService: vi.fn(() => ({ getConfig: vi.fn() })),
  ConfigService: class {},
}));

const emailMock = vi.hoisted(() => ({
  invalidateEmailCache: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./email.js', () => emailMock);

import { prisma } from '../lib/prisma.js';
import { readPlatformDockerSecret, writePlatformDockerSecret } from '../lib/docker-secrets.js';
import { encryptAsync } from './config.js';
import { listPlatformSecrets, rotatePlatformSecret } from './platform-secrets.js';

const executeRaw = prisma.$executeRawUnsafe as unknown as ReturnType<typeof vi.fn>;
const upsert = (prisma.systemConfig as any).upsert as ReturnType<typeof vi.fn>;
const readDocker = readPlatformDockerSecret as unknown as ReturnType<typeof vi.fn>;
const writeDocker = writePlatformDockerSecret as unknown as ReturnType<typeof vi.fn>;

describe('platform secrets service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.JWT_SECRET;
    delete process.env.MAXMIND_LICENSE_KEY;
  });

  it('rotates a generated JWT secret and stores it encrypted', async () => {
    const result = await rotatePlatformSecret('JWT_SECRET');

    expect(result.key).toBe('JWT_SECRET');
    expect(result.restartRequired).toBe(true);
    expect(result.message).toMatch(/JWT Secret rotated/);
    expect(result.message).toMatch(/restart is required/);
    expect(encryptAsync).toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: 'secrets.jwt' },
        update: { value: expect.stringMatching(/^enc:/), encrypted: true },
      })
    );
    // the env cache is refreshed for module-load reads
    expect(process.env.JWT_SECRET).toBe((encryptAsync as any).mock.calls[0][0]);
  });

  it('rotates PostgreSQL password immediately via ALTER ROLE', async () => {
    process.env.POSTGRES_USER = 'orchestrator';
    const result = await rotatePlatformSecret('POSTGRES_PASSWORD', 'NewPass123!abcdef');

    expect(executeRaw).toHaveBeenCalledWith(
      'ALTER ROLE "orchestrator" WITH PASSWORD $1',
      'NewPass123!abcdef'
    );
    expect(result.message).toMatch(/PostgreSQL Password rotated/);
    delete process.env.POSTGRES_USER;
  });

  it('rejects invalid manual values', async () => {
    await expect(rotatePlatformSecret('JWT_SECRET', 'short')).rejects.toThrow(/at least 32/);
    await expect(rotatePlatformSecret('POSTGRES_PASSWORD', "bad'password12345")).rejects.toThrow(
      /single quotes/
    );
    await expect(rotatePlatformSecret('UNKNOWN' as any, 'x')).rejects.toThrow(
      /Unknown platform secret/
    );
  });

  it('warns when the Docker secret file could not be updated', async () => {
    writeDocker.mockReturnValueOnce(false);

    const result = await rotatePlatformSecret('REDIS_PASSWORD', 'RedisPass123!xyz');

    expect(result.message).toMatch(/Update the Docker secret file/);
  });

  it('invalidates the email cache when SMTP_PASS rotates', async () => {
    const { invalidateEmailCache } = emailMock;
    await rotatePlatformSecret('SMTP_PASS', 'SmtpPass123!xyz');
    expect(invalidateEmailCache).toHaveBeenCalled();
  });

  it('lists secrets from config, then env, then docker secret fallback', async () => {
    const { getConfigService } = await import('./config.js');
    const getConfig = vi.fn();
    (getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ getConfig });

    // JWT from config, MAXMIND from env, PVE from docker secret file
    getConfig.mockImplementation(async (key: string) =>
      key === 'secrets.jwt' ? 'configured-jwt-value-0123456789' : null
    );
    process.env.MAXMIND_LICENSE_KEY = 'maxmind-env-value-1234567890';
    readDocker.mockImplementation((key: string) =>
      key === 'PVE_API_TOKEN' ? 'pve-docker-value-1234567890' : null
    );

    const secrets = await listPlatformSecrets();
    const byKey = Object.fromEntries(secrets.map((s) => [s.key, s]));

    expect(byKey.JWT_SECRET.configured).toBe(true);
    expect(byKey.JWT_SECRET.currentPrefix).toBe('conf****6789');
    expect(byKey.MAXMIND_LICENSE_KEY.currentPrefix).toBe('maxm****7890');
    expect(byKey.PVE_API_TOKEN.currentPrefix).toBe('pve-****7890');
    // at least one secret exists per metadata entry
    expect(secrets.length).toBeGreaterThanOrEqual(9);
  });

  it('reports unconfigured secrets with a null prefix', async () => {
    const { getConfigService } = await import('./config.js');
    (getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      getConfig: async () => null,
    });
    readDocker.mockReturnValue(null);

    const secrets = await listPlatformSecrets();
    const stripe = secrets.find((s) => s.key === 'STRIPE_SECRET_KEY');
    expect(stripe?.configured).toBe(false);
    expect(stripe?.currentPrefix).toBeNull();
  });
});
