import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    session: {
      deleteMany: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock('../../services/config.js', () => ({
  // Regular function (not arrow) so `new ConfigService()` works — vitest 4
  // rejects arrow implementations as constructors.
  ConfigService: vi.fn().mockImplementation(function () {
    return {
      getConfig: vi.fn().mockResolvedValue({
        enabled: true,
        issuerUrl: 'https://idp.example.com',
        clientId: 'test-client',
      }),
    };
  }),
}));

vi.mock('../../utils/jwt.js', () => ({
  verifyKeycloakToken: vi.fn(),
}));

vi.mock('../../services/audit.js', () => ({
  audit: vi.fn().mockResolvedValue(undefined),
  getAuditContext: vi.fn().mockReturnValue({}),
}));

import { prisma } from '../../lib/prisma.js';
import { verifyKeycloakToken } from '../../utils/jwt.js';
import request from 'supertest';
import express from 'express';
import { backchannelRouter } from './backchannel.js';

const mockPrisma = prisma as unknown as {
  session: { deleteMany: ReturnType<typeof vi.fn> };
  user: { findUnique: ReturnType<typeof vi.fn> };
};

describe('Backchannel Logout', () => {
  const app = express();
  app.use(express.json());
  app.use('/auth/backchannel', backchannelRouter);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 400 without logout_token', async () => {
    const res = await request(app).post('/auth/backchannel/logout').send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('logout_token required');
  });

  it('invalidates sessions by sid claim', async () => {
    (verifyKeycloakToken as any).mockResolvedValue({
      sid: 'session-123',
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
    });
    mockPrisma.session.deleteMany.mockResolvedValue({ count: 2 });

    const res = await request(app)
      .post('/auth/backchannel/logout')
      .send({ logout_token: 'valid-token' });

    expect(res.status).toBe(200);
    expect(mockPrisma.session.deleteMany).toHaveBeenCalledWith({
      where: { oidcSid: 'session-123' },
    });
  });

  it('falls back to subject when sid is missing', async () => {
    (verifyKeycloakToken as any).mockResolvedValue({
      sub: 'user-sub-1',
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
    });
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1' });
    mockPrisma.session.deleteMany.mockResolvedValue({ count: 3 });

    const res = await request(app)
      .post('/auth/backchannel/logout')
      .send({ logout_token: 'valid-token' });

    expect(res.status).toBe(200);
    expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
      where: { oidcSubject: 'user-sub-1' },
    });
  });

  it('returns 400 for invalid logout_token', async () => {
    (verifyKeycloakToken as any).mockRejectedValue(new Error('invalid token'));

    const res = await request(app)
      .post('/auth/backchannel/logout')
      .send({ logout_token: 'bad-token' });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Invalid logout_token');
  });
});
