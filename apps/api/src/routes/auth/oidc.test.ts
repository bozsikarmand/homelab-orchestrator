import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../repositories/orgMember.js', () => ({
  orgMemberRepository: {
    create: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../../repositories/organization.js', () => ({
  organizationRepository: {
    findFirst: vi.fn(),
  },
}));

vi.mock('../../repositories/session.js', () => ({
  sessionRepository: {
    create: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../../repositories/user.js', () => ({
  userRepository: {
    findFirst: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock('../../services/audit.js', () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  getAuditContext: vi.fn().mockReturnValue({}),
}));

vi.mock('../../utils/cookies.js', () => ({
  setAuthCookies: vi.fn(),
}));

vi.mock('../../middleware/rateLimit.js', () => ({
  exchangeRateLimit: vi.fn((_req, _res, next) => next()),
}));

vi.mock('../../lib/logger.js', () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    child: vi.fn().mockReturnThis(),
  },
}));

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    user: {
      findUniqueOrThrow: vi.fn(),
    },
  },
}));

vi.mock('../../services/config.js', () => ({
  ConfigService: class {
    async getConfig() {
      return {
        clientId: 'test-client',
        issuerUrl: 'https://idp.example.com',
      };
    }
  },
}));

vi.mock('../../utils/jwt.js', () => ({
  generateAccessToken: vi.fn().mockReturnValue('access-token'),
  generateRefreshToken: vi.fn().mockReturnValue('refresh-token'),
  getRefreshTokenExpiry: vi.fn().mockReturnValue(new Date()),
  hashRefreshToken: vi.fn().mockReturnValue('hashed'),
  verifyKeycloakToken: vi.fn(),
  extractKeycloakProfile: vi.fn(),
}));

import { verifyKeycloakToken, extractKeycloakProfile } from '../../utils/jwt.js';
import { userRepository } from '../../repositories/user.js';
import { prisma } from '../../lib/prisma.js';
import request from 'supertest';
import express from 'express';
import { oidcRouter } from './oidc.js';

const mockVerifyKeycloakToken = verifyKeycloakToken as unknown as ReturnType<typeof vi.fn>;
const mockExtractProfile = extractKeycloakProfile as unknown as ReturnType<typeof vi.fn>;
const mockUserRepo = userRepository as unknown as {
  findFirst: ReturnType<typeof vi.fn>;
  findUniqueOrThrow: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
};

describe('oidcRouter /keycloak/exchange', () => {
  let app: express.Express;

  beforeEach(() => {
    vi.clearAllMocks();

    app = express();
    app.use(express.json());
    app.use('/auth/oidc', oidcRouter);

    mockExtractProfile.mockReturnValue({
      sub: 'subject-1',
      email: 'test@example.com',
      name: 'Test User',
      emailVerified: true,
    });
  });

  it('rejects an id_token whose nonce does not match the supplied nonce', async () => {
    mockVerifyKeycloakToken.mockImplementation(async (token: string) => {
      if (token === 'valid-token') {
        return { sub: 'subject-1', sid: 'session-1' };
      }
      // id_token
      return { sub: 'subject-1', nonce: 'expected-nonce' };
    });

    const res = await request(app).post('/auth/oidc/keycloak/exchange').send({
      token: 'valid-token',
      idToken: 'valid-id-token',
      nonce: 'attacker-nonce',
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/nonce/i);
    expect(mockUserRepo.findFirst).not.toHaveBeenCalled();
  });

  it('accepts the exchange when id_token nonce matches', async () => {
    mockVerifyKeycloakToken.mockImplementation(async (token: string) => {
      if (token === 'valid-token') {
        return { sub: 'subject-1', sid: 'session-1' };
      }
      return { sub: 'subject-1', nonce: 'matching-nonce' };
    });

    mockUserRepo.findFirst.mockResolvedValue({
      id: 'user-1',
      email: 'test@example.com',
      name: 'Test User',
      isActive: true,
      oidcSubject: 'subject-1',
      orgMemberships: [{ org: { id: 'org-1', name: 'Default', slug: 'default' }, role: 'MEMBER' }],
    });

    const res = await request(app).post('/auth/oidc/keycloak/exchange').send({
      token: 'valid-token',
      idToken: 'valid-id-token',
      nonce: 'matching-nonce',
    });

    expect(res.status).toBe(200);
    expect(res.body.user).toBeDefined();
  });

  it('does not link an existing local account by email alone', async () => {
    mockVerifyKeycloakToken.mockImplementation(async (token: string) => {
      if (token === 'valid-token') {
        return { sub: 'subject-attacker', sid: 'session-1' };
      }
      return { sub: 'subject-attacker', nonce: 'matching-nonce' };
    });

    // The query is by oidcSubject, so no existing user is returned even though
    // a local account with the same email exists.
    mockUserRepo.findFirst.mockResolvedValue(null);
    mockUserRepo.create.mockResolvedValue({ id: 'user-new', email: 'test@example.com' });
    mockUserRepo.findUniqueOrThrow.mockResolvedValue({
      id: 'user-new',
      email: 'test@example.com',
      name: 'New SSO User',
      isActive: true,
      orgMemberships: [{ org: { id: 'org-1', name: 'Default', slug: 'default' }, role: 'MEMBER' }],
    });

    const res = await request(app).post('/auth/oidc/keycloak/exchange').send({
      token: 'valid-token',
      idToken: 'valid-id-token',
      nonce: 'matching-nonce',
    });

    expect(mockUserRepo.update).not.toHaveBeenCalled();
    expect(mockUserRepo.create).toHaveBeenCalled();
    expect(res.status).toBe(200);
  });
});
