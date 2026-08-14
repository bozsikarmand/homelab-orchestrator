import { vi, describe, it, expect, beforeEach } from 'vitest';

const { validateMock } = vi.hoisted(() => ({ validateMock: vi.fn() }));

vi.mock('../lib/prisma.js', () => ({
  prisma: {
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
  },
  Secret: {
    fromBase32: vi.fn().mockReturnValue({ base32: 'JBSWY3DPEHPK3PXP' }),
  },
}));

import { validateTotp } from './mfa.js';
import { mfaMethodRepository } from '../repositories/mfaMethod.js';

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
    mockRepo.update.mockImplementation(({ data }: { data: { lastUsedCode: string; lastUsedAt: Date } }) => {
      method.lastUsedCode = data.lastUsedCode;
      method.lastUsedAt = data.lastUsedAt;
      return Promise.resolve(method);
    });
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
});
