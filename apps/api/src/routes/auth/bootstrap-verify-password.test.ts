import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN' };
    next();
  },
  getAuthMode: vi.fn(),
}));

vi.mock('../../repositories/user.js', () => ({
  userRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../../utils/password.js', () => ({
  verifyPassword: vi.fn(),
}));

import { getAuthMode } from '../../middleware/auth.js';
import { userRepository } from '../../repositories/user.js';
import { verifyPassword } from '../../utils/password.js';
import request from 'supertest';
import express from 'express';
import { bootstrapRouter } from './bootstrap.js';

const mockAuthMode = getAuthMode as unknown as ReturnType<typeof vi.fn>;
const mockUserRepo = userRepository as unknown as { findUnique: ReturnType<typeof vi.fn> };
const mockVerifyPassword = verifyPassword as unknown as ReturnType<typeof vi.fn>;

describe('POST /auth/verify-password (F-P2-008)', () => {
  const app = express();
  app.use(express.json());
  app.use('/auth', bootstrapRouter);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects local password verification when Keycloak SSO is active', async () => {
    mockAuthMode.mockResolvedValue({ mode: 'keycloak' });
    mockUserRepo.findUnique.mockResolvedValue({ id: 'user-1', password: null });

    const res = await request(app).post('/auth/verify-password').send({ password: 'secret' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SSO_REAUTH_REQUIRED');
    expect(mockVerifyPassword).not.toHaveBeenCalled();
  });

  it('verifies local password in bootstrap mode', async () => {
    mockAuthMode.mockResolvedValue({ mode: 'local' });
    mockUserRepo.findUnique.mockResolvedValue({ id: 'user-1', password: 'hashed' });
    mockVerifyPassword.mockResolvedValue(true);

    const res = await request(app).post('/auth/verify-password').send({ password: 'secret' });

    expect(res.status).toBe(200);
    expect(res.body.valid).toBe(true);
    expect(mockVerifyPassword).toHaveBeenCalledWith('hashed', 'secret');
  });

  it('returns 401 for wrong local password', async () => {
    mockAuthMode.mockResolvedValue({ mode: 'local' });
    mockUserRepo.findUnique.mockResolvedValue({ id: 'user-1', password: 'hashed' });
    mockVerifyPassword.mockResolvedValue(false);

    const res = await request(app).post('/auth/verify-password').send({ password: 'wrong' });

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('INVALID_PASSWORD');
  });
});
