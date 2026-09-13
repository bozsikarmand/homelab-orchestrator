import { vi, describe, it, expect, beforeEach } from 'vitest';

const { validateMock, mockSecretBase32 } = vi.hoisted(() => ({
  validateMock: vi.fn(),
  mockSecretBase32: 'JBSWY3DPEHPK3PXP',
}));

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    user: {
      findUniqueOrThrow: vi.fn().mockResolvedValue({ email: 'user@example.com' }),
    },
    mfaMethod: {
      findMany: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

vi.mock('otpauth', () => ({
  TOTP: class {
    validate = validateMock;
    toString = vi.fn().mockReturnValue('otpauth://totp/test');
  },
  Secret: class {
    base32 = mockSecretBase32;
    static fromBase32 = vi.fn().mockReturnValue({ base32: mockSecretBase32 });
  },
}));

vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,xxx'),
  },
}));

vi.mock('./config.js', () => ({
  encryptAsync: vi.fn(async (text: string) => `enc:${text}`),
  decryptAsync: vi.fn(async (blob: string) => (blob.startsWith('enc:') ? blob.slice(4) : blob)),
}));

import { validateTotp, enrollTotp } from './mfa.js';
import { mfaMethodRepository } from '../repositories/mfaMethod.js';
import { prisma } from '../lib/prisma.js';

const mockRepo = mfaMethodRepository as unknown as {
  findMany: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
};

describe('validateTotp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('accepts a valid TOTP code and records it for replay protection', async () => {
    const method = {
      id: 'mfa-1',
      userId: 'user-1',
      secret: 'JBSWY3DPEHPK3PXP',
      verified: true,
      lastUsedCode: null,
      lastUsedAt: null,
    };

    mockRepo.findMany.mockResolvedValue([method]);
    mockRepo.update.mockImplementation(
      ({ data }: { data: { lastUsedCode: string; lastUsedAt: Date } }) => {
        method.lastUsedCode = data.lastUsedCode;
        method.lastUsedAt = data.lastUsedAt;
        return Promise.resolve(method);
      }
    );
    validateMock.mockReturnValue(0);

    const result = await validateTotp('user-1', '123456');
    expect(result).toBe(true);
    expect(mockRepo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'mfa-1' },
        data: expect.objectContaining({ lastUsedCode: '123456' }),
      })
    );
  });

  it('rejects the same TOTP code within the same 30-second window', async () => {
    const now = new Date();
    const method = {
      id: 'mfa-1',
      userId: 'user-1',
      secret: 'JBSWY3DPEHPK3PXP',
      verified: true,
      lastUsedCode: '123456',
      lastUsedAt: now,
    };

    mockRepo.findMany.mockResolvedValue([method]);
    validateMock.mockReturnValue(0);

    const result = await validateTotp('user-1', '123456');
    expect(result).toBe(false);
    expect(mockRepo.update).not.toHaveBeenCalled();
  });

  it('accepts the same code after the 30-second window has passed', async () => {
    const method = {
      id: 'mfa-1',
      userId: 'user-1',
      secret: 'JBSWY3DPEHPK3PXP',
      verified: true,
      lastUsedCode: '123456',
      lastUsedAt: new Date(Date.now() - 31_000),
    };

    mockRepo.findMany.mockResolvedValue([method]);
    mockRepo.update.mockResolvedValue(method);
    validateMock.mockReturnValue(0);

    const result = await validateTotp('user-1', '123456');
    expect(result).toBe(true);
  });

  it('returns false when no verified TOTP methods exist', async () => {
    mockRepo.findMany.mockResolvedValue([]);

    const result = await validateTotp('user-1', '123456');
    expect(result).toBe(false);
  });

  it('returns false for an invalid TOTP code', async () => {
    mockRepo.findMany.mockResolvedValue([
      {
        id: 'mfa-1',
        userId: 'user-1',
        secret: 'JBSWY3DPEHPK3PXP',
        verified: true,
        lastUsedCode: null,
        lastUsedAt: null,
      },
    ]);
    validateMock.mockReturnValue(null);

    const result = await validateTotp('user-1', '000000');
    expect(result).toBe(false);
  });

  describe('enrollTotp (F-P2-006)', () => {
    it('stores the TOTP secret encrypted', async () => {
      const mockCreate = prisma.mfaMethod.create as unknown as ReturnType<typeof vi.fn>;
      mockCreate.mockResolvedValue({
        id: 'mfa-new',
        userId: 'user-1',
        secret: 'encrypted',
        verified: false,
      });

      await enrollTotp('user-1');

      expect(mockCreate).toHaveBeenCalled();
      const storedSecret = mockCreate.mock.calls[0][0].data.secret;
      expect(storedSecret).not.toBe(mockSecretBase32);
      expect(typeof storedSecret).toBe('string');
      expect(storedSecret.length).toBeGreaterThan(mockSecretBase32.length);
    });
  });
});
