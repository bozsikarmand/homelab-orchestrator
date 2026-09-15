import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.hoisted(() => {
  process.env.RESET_TOKEN_SECRET = 'test-reset-secret';
});

vi.mock('../../utils/password.js', () => ({
  hashPassword: vi.fn(async (pw: string) => `hashed:${pw}`),
  verifyPassword: vi.fn(async (hash: string, pw: string) => hash === `hashed:${pw}`),
}));

const pwnedMock = vi.hoisted(() => vi.fn());
vi.mock('../../utils/password-check.js', () => ({
  checkPwnedPassword: pwnedMock,
}));

vi.mock('../../utils/jwt.js', () => ({
  generateAccessToken: vi.fn().mockReturnValue('access-token'),
  generateRefreshToken: vi.fn().mockReturnValue('refresh-token'),
  getRefreshTokenExpiry: vi.fn().mockReturnValue(new Date('2030-01-01')),
  hashRefreshToken: vi.fn((t: string) => `hashed:${t}`),
}));

const authModeMock = vi.hoisted(() => vi.fn());

vi.mock('../../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = {
      userId: 'user-1',
      email: 'a@b.co',
      orgId: 'org-1',
      orgRole: 'ADMIN',
      mfaVerified: false,
    };
    next();
  },
  getAuthMode: authModeMock,
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

const mfaMock = vi.hoisted(() => ({
  hasMfaEnabled: vi.fn(),
  validateTotp: vi.fn(),
}));

vi.mock('../../services/mfa.js', () => mfaMock);

const resetEmailMock = vi.hoisted(() => vi.fn());
vi.mock('../../services/email.js', () => ({
  sendPasswordResetEmail: resetEmailMock,
}));

const cookieMock = vi.hoisted(() => ({
  setAuthCookies: vi.fn(),
  setMfaCookie: vi.fn(),
  clearMfaCookie: vi.fn(),
}));
vi.mock('../../utils/cookies.js', () => cookieMock);

vi.mock('../../services/audit.js', () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  auditRequest: vi.fn().mockResolvedValue(undefined),
  getAuditContext: vi.fn(() => ({ ip: '127.0.0.1', userAgent: 'test' })),
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../../repositories/passwordResetToken.js', () => ({
  passwordResetTokenRepository: repoMockH(['create', 'findFirst']),
}));
vi.mock('../../repositories/session.js', () => ({
  sessionRepository: repoMockH(['create', 'deleteMany']),
}));
vi.mock('../../repositories/user.js', () => ({
  userRepository: repoMockH(['findUnique', 'findUniqueOrThrow', 'update']),
  resetPassword: vi.fn(),
}));
vi.mock('../../repositories/organization.js', () => ({
  createBootstrapInstance: vi.fn(),
  organizationRepository: repoMockH(['findUnique', 'findMany']),
  createOrganizationWithOwner: vi.fn(),
  deleteOrganizationWithDependencies: vi.fn(),
}));

vi.mock('../../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { passwordResetTokenRepository } from '../../repositories/passwordResetToken.js';
import { sessionRepository } from '../../repositories/session.js';
import { userRepository, resetPassword } from '../../repositories/user.js';
import { bootstrapRouter } from './bootstrap.js';

const resetTokens = passwordResetTokenRepository as any;
const sessions = sessionRepository as any;
const users = userRepository as any;
const resetPasswordFn = resetPassword as unknown as ReturnType<typeof vi.fn>;

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  app = express();
  app.use(express.json());
  app.use('/auth', bootstrapRouter);
});

afterEach(() => {
  delete process.env.ORCHESTRATOR_PUBLIC_URL;
});

describe('bootstrap auth routes (extended)', () => {
  it('mfa-verify rejects bad codes and issues a session on success', async () => {
    mfaMock.validateTotp.mockResolvedValue(false);
    expect((await request(app).post('/auth/mfa-verify').send({ code: '000000' })).status).toBe(400);

    mfaMock.validateTotp.mockResolvedValue(true);
    users.findUniqueOrThrow.mockResolvedValue({
      id: 'user-1',
      email: 'a@b.co',
      orgMemberships: [
        { role: 'ADMIN', org: { id: 'org-1', name: 'Acme', slug: 'acme', requireMfa: true } },
      ],
      mfaMethods: [{ id: 'm1' }],
    });
    sessions.create.mockResolvedValue({});

    const res = await request(app).post('/auth/mfa-verify').send({ code: '123456' });

    expect(res.status).toBe(200);
    expect(sessions.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        refreshToken: 'hashed:refresh-token',
        mfaVerified: true,
      }),
    });
    expect(cookieMock.setAuthCookies).toHaveBeenCalled();
  });

  it('change-password guards SSO accounts, current password and breaches', async () => {
    users.findUnique.mockResolvedValueOnce({ id: 'user-1', password: null });
    expect(
      (
        await request(app)
          .post('/auth/change-password')
          .send({ currentPassword: 'x', newPassword: 'NewPass123' })
      ).status
    ).toBe(400);

    users.findUnique.mockResolvedValue({ id: 'user-1', password: 'hashed:old' });
    expect(
      (
        await request(app)
          .post('/auth/change-password')
          .send({ currentPassword: 'wrong', newPassword: 'NewPass123' })
      ).status
    ).toBe(400);

    pwnedMock.mockResolvedValue(500);
    const pwned = await request(app)
      .post('/auth/change-password')
      .send({ currentPassword: 'old', newPassword: 'NewPass123' });
    expect(pwned.status).toBe(400);
    expect(pwned.body.error).toMatch(/500 data breaches/);

    pwnedMock.mockResolvedValue(0);
    users.update.mockResolvedValue({});
    sessions.deleteMany.mockResolvedValue({});
    const ok = await request(app)
      .post('/auth/change-password')
      .send({ currentPassword: 'old', newPassword: 'NewPass123' });
    expect(ok.status).toBe(200);
    expect(users.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { password: 'hashed:NewPass123' },
    });
    expect(sessions.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
  });

  it('forgot-password never reveals account existence', async () => {
    users.findUnique.mockResolvedValueOnce(null);
    const unknown = await request(app).post('/auth/forgot-password').send({ email: 'nobody@x.co' });
    expect(unknown.status).toBe(200);
    expect(resetTokens.create).not.toHaveBeenCalled();

    users.findUnique.mockResolvedValue({ id: 'user-1', email: 'a@b.co', password: 'hashed:x' });
    process.env.ORCHESTRATOR_PUBLIC_URL = 'https://app.example.com/';
    resetEmailMock.mockResolvedValue(undefined);

    const res = await request(app).post('/auth/forgot-password').send({ email: 'a@b.co' });

    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/If the email exists/);
    expect(resetTokens.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        expiresAt: expect.any(Date),
      }),
    });
    expect(resetEmailMock).toHaveBeenCalledWith(
      'a@b.co',
      expect.stringMatching(
        /^https:\/\/app\.example\.com\/reset-password\?token=[a-f0-9]{64}&signature=[a-f0-9]{64}$/
      )
    );
  });

  it('forgot-password skips email without an HTTPS public URL', async () => {
    users.findUnique.mockResolvedValue({ id: 'user-1', email: 'a@b.co', password: 'hashed:x' });
    process.env.ORCHESTRATOR_PUBLIC_URL = 'http://insecure.local';

    const res = await request(app).post('/auth/forgot-password').send({ email: 'a@b.co' });

    expect(res.status).toBe(200);
    expect(resetEmailMock).not.toHaveBeenCalled();
  });

  it('reset-password validates the signature and consumes the token', async () => {
    const bad = await request(app)
      .post('/auth/reset-password')
      .send({ token: 'tok', signature: 'bad', password: 'NewPass123' });
    expect(bad.status).toBe(400);

    // signature helper is internal — use a valid-shaped request and let the
    // repository miss emulate an unknown token
    resetTokens.findFirst.mockResolvedValue(null);
    users.findUnique.mockResolvedValue({ id: 'user-1' });
    const crypto = await import('crypto');
    process.env.RESET_TOKEN_SECRET = 'test-reset-secret';
    const token = 'a'.repeat(64);
    const signature = crypto.createHmac('sha256', 'test-reset-secret').update(token).digest('hex');

    const missing = await request(app)
      .post('/auth/reset-password')
      .send({ token, signature, password: 'NewPass123' });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toMatch(/Invalid or expired token/);

    resetTokens.findFirst.mockResolvedValue({ id: 'prt-1', user: { id: 'user-1' } });
    resetPasswordFn.mockResolvedValue(undefined);
    const ok = await request(app)
      .post('/auth/reset-password')
      .send({ email: 'a@b.co', token, signature, password: 'NewPass123' });
    expect(ok.status).toBe(200);
    expect(resetPasswordFn).toHaveBeenCalledWith('user-1', 'prt-1', 'hashed:NewPass123');
  });

  it('GET /me returns the user context with the current org', async () => {
    users.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).get('/auth/me')).status).toBe(404);

    users.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'a@b.co',
      name: 'Admin',
      isPlatformAdmin: true,
      orgMemberships: [
        { orgId: 'org-1', org: { id: 'org-1', name: 'Acme', slug: 'acme', requireMfa: false } },
        { orgId: 'org-2', org: { id: 'org-2', name: 'Beta', slug: 'beta', requireMfa: true } },
      ],
      mfaMethods: [{ id: 'm1' }],
    });

    const res = await request(app).get('/auth/me');

    expect(res.status).toBe(200);
    expect(res.body.user).toEqual(
      expect.objectContaining({ id: 'user-1', email: 'a@b.co', isPlatformAdmin: true })
    );
    // req.user.orgId wins as the current org
    expect(res.body.currentOrg.id).toBe('org-1');
    expect(res.body.orgs).toHaveLength(2);
    expect(res.body.mfaEnrolled).toBe(true);
  });
});
