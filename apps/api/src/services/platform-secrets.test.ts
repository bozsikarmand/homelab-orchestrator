import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    systemConfig: { upsert: vi.fn().mockResolvedValue({}) },
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../lib/docker-secrets.js', () => ({
  readPlatformDockerSecret: vi.fn().mockReturnValue(undefined),
  writePlatformDockerSecret: vi.fn().mockReturnValue(true),
}));

vi.mock('./config.js', () => ({
  encryptAsync: vi.fn().mockResolvedValue('encrypted'),
  getConfigService: vi.fn(),
}));

vi.mock('./email.js', () => ({
  invalidateEmailCache: vi.fn().mockResolvedValue(undefined),
}));

import { prisma } from '../lib/prisma.js';
import { readPlatformDockerSecret, writePlatformDockerSecret } from '../lib/docker-secrets.js';
import { encryptAsync, getConfigService } from './config.js';
import { invalidateEmailCache } from './email.js';
import {
  rotatePlatformSecret,
  listPlatformSecrets,
  PLATFORM_SECRET_KEYS,
} from './platform-secrets.js';

const upsertMock = prisma.systemConfig.upsert as unknown as ReturnType<typeof vi.fn>;
const executeRawMock = prisma.$executeRawUnsafe as unknown as ReturnType<typeof vi.fn>;
const writeSecretMock = writePlatformDockerSecret as unknown as ReturnType<typeof vi.fn>;
const readSecretMock = readPlatformDockerSecret as unknown as ReturnType<typeof vi.fn>;
const getConfigServiceMock = getConfigService as unknown as ReturnType<typeof vi.fn>;

const ENV_KEYS = [...PLATFORM_SECRET_KEYS];

beforeEach(() => {
  vi.clearAllMocks();
  writeSecretMock.mockReturnValue(true);
  readSecretMock.mockReturnValue(undefined);
  for (const key of ENV_KEYS) delete process.env[key];
  getConfigServiceMock.mockReturnValue({
    getConfig: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

describe('rotatePlatformSecret', () => {
  it('stores an explicitly provided valid value and updates the env', async () => {
    const value = 'a'.repeat(40);
    const result = await rotatePlatformSecret('JWT_SECRET', value);

    expect(encryptAsync).toHaveBeenCalledWith(value);
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: 'secrets.jwt' },
        update: { value: 'encrypted', encrypted: true },
      })
    );
    expect(process.env.JWT_SECRET).toBe(value);
    expect(result).toMatchObject({
      key: 'JWT_SECRET',
      newPrefix: 'aaaa****aaaa',
      restartRequired: true,
    });
    expect(result.message).toContain('rotated');
    expect(result.message).toContain('restart');
  });

  it('rejects values failing the validator', async () => {
    await expect(rotatePlatformSecret('JWT_SECRET', 'short')).rejects.toThrow();
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it('generates a value when none is provided', async () => {
    const result = await rotatePlatformSecret('API_KEY_HASH_SECRET');
    expect(process.env.API_KEY_HASH_SECRET).toBeTruthy();
    expect(result.newPrefix).toMatch(/^.{4}\*{4}.{4}$/);
  });

  it('rotates the postgres role password for POSTGRES_PASSWORD', async () => {
    process.env.POSTGRES_USER = 'orchestrator';
    const value = 'b'.repeat(40);
    await rotatePlatformSecret('POSTGRES_PASSWORD', value);
    expect(executeRawMock).toHaveBeenCalledWith(
      'ALTER ROLE "orchestrator" WITH PASSWORD $1',
      value
    );
  });

  it('rejects unsafe postgres user names', async () => {
    process.env.POSTGRES_USER = 'bad"; DROP--';
    await expect(rotatePlatformSecret('POSTGRES_PASSWORD', 'c'.repeat(40))).rejects.toThrow(
      /Invalid PostgreSQL user/
    );
  });

  it('advises a host secret update when the docker write fails', async () => {
    writeSecretMock.mockReturnValue(false);
    const result = await rotatePlatformSecret('REDIS_PASSWORD', 'd'.repeat(40));
    expect(result.message).toContain('Docker secret file on the host');
  });

  it('invalidates the email cache when SMTP_PASS rotates', async () => {
    await rotatePlatformSecret('SMTP_PASS', 'e'.repeat(40));
    expect(invalidateEmailCache).toHaveBeenCalled();
  });
});

describe('listPlatformSecrets', () => {
  it('prefers the encrypted config, then env, then the docker secret file', async () => {
    getConfigServiceMock.mockReturnValue({
      getConfig: vi.fn().mockImplementation((key: string) => {
        if (key === 'secrets.jwt') return Promise.resolve('x'.repeat(36));
        return Promise.resolve(undefined);
      }),
    });
    process.env.REDIS_PASSWORD = 'y'.repeat(36);
    readSecretMock.mockImplementation((key: string) =>
      key === 'RESTIC_PASSWORD' ? 'z'.repeat(36) : undefined
    );

    const list = await listPlatformSecrets();
    const byKey = Object.fromEntries(list.map((item) => [item.key, item]));

    expect(byKey['JWT_SECRET'].configured).toBe(true);
    expect(byKey['JWT_SECRET'].currentPrefix).toBe('xxxx****xxxx');
    expect(byKey['REDIS_PASSWORD'].configured).toBe(true);
    expect(byKey['RESTIC_PASSWORD'].configured).toBe(true);
    expect(byKey['LICENSE_SECRET'].configured).toBe(false);
    expect(byKey['LICENSE_SECRET'].currentPrefix).toBeNull();
  });

  it('covers every declared platform secret key', async () => {
    const list = await listPlatformSecrets();
    expect(list.map((i) => i.key).sort()).toEqual([...PLATFORM_SECRET_KEYS].sort());
  });
});
