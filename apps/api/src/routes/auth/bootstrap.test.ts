import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../repositories/passwordResetToken.js', () => ({
  passwordResetTokenRepository: {
    create: vi.fn().mockResolvedValue({}),
    findFirst: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../../repositories/user.js', () => ({
  userRepository: {
    findUnique: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
  },
  resetPassword: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../repositories/session.js', () => ({
  sessionRepository: {
    deleteMany: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../../services/email.js', () => ({
  sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../services/audit.js', () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  getAuditContext: vi.fn().mockReturnValue({}),
}));

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    $transaction: vi.fn(async (ops) => {
      for (const op of ops) await op;
    }),
  },
}));

vi.mock('../../utils/password.js', () => ({
  hashPassword: vi.fn().mockResolvedValue('hashed-password'),
  verifyPassword: vi.fn(),
}));

import { passwordResetTokenRepository } from '../../repositories/passwordResetToken.js';
import { userRepository, resetPassword } from '../../repositories/user.js';
import { sendPasswordResetEmail } from '../../services/email.js';
import { createHmac } from 'crypto';
import request from 'supertest';
import express from 'express';
import { bootstrapRouter } from './bootstrap.js';

const mockResetRepo = passwordResetTokenRepository as unknown as {
  findFirst: ReturnType<typeof vi.fn>;
};
const mockUserRepo = userRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockResetPassword = resetPassword as unknown as ReturnType<typeof vi.fn>;
const mockSendEmail = sendPasswordResetEmail as unknown as ReturnType<typeof vi.fn>;

function signResetToken(token: string): string {
  const secret = process.env.JWT_SECRET!;
  return createHmac('sha256', secret).update(token).digest('hex');
}

describe('bootstrapRouter password reset', () => {
  const app = express();
  app.use(express.json());
  app.use('/auth', bootstrapRouter);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects reset with an invalid signature', async () => {
    mockUserRepo.findUnique.mockResolvedValue({ id: 'user-1', email: 'test@example.com' });
    mockResetRepo.findFirst.mockResolvedValue({
      id: 'reset-1',
      user: { id: 'user-1' },
    });

    const res = await request(app).post('/auth/reset-password').send({
      token: 'valid-token',
      signature: 'invalid-signature',
      password: 'newpassword123',
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/signature/i);
    expect(mockUserRepo.update).not.toHaveBeenCalled();
  });

  it('resets password when signature is valid', async () => {
    const token = 'valid-token';
    const signature = signResetToken(token);

    mockUserRepo.findUnique.mockResolvedValue({ id: 'user-1', email: 'test@example.com' });
    mockResetRepo.findFirst.mockResolvedValue({
      id: 'reset-1',
      user: { id: 'user-1' },
    });

    const res = await request(app).post('/auth/reset-password').send({
      token,
      signature,
      password: 'newpassword123',
    });

    expect(res.status).toBe(200);
    expect(mockResetPassword).toHaveBeenCalledWith('user-1', 'reset-1', 'hashed-password');
  });

  it('sends a signed HTTPS reset link via email', async () => {
    const origPublicUrl = process.env.ORCHESTRATOR_PUBLIC_URL;
    process.env.ORCHESTRATOR_PUBLIC_URL = 'https://app.example.com';

    try {
      mockUserRepo.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'test@example.com',
        password: 'hashed',
      });

      await request(app).post('/auth/forgot-password').send({ email: 'test@example.com' });

      expect(mockSendEmail).toHaveBeenCalled();
      const resetUrl = mockSendEmail.mock.calls[0][1] as string;
      expect(resetUrl).toMatch(/^https:\/\/app\.example\.com\/reset-password\?token=/);
      expect(resetUrl).toContain('&signature=');
      expect(resetUrl).not.toMatch(/token=[^&]*$/); // signature must follow token
    } finally {
      if (origPublicUrl === undefined) {
        delete process.env.ORCHESTRATOR_PUBLIC_URL;
      } else {
        process.env.ORCHESTRATOR_PUBLIC_URL = origPublicUrl;
      }
    }
  });
});
