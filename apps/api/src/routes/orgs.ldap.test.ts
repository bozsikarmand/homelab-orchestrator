import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    orgMember: { findUnique: vi.fn() },
    ldapDirectoryConfig: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  },
}));

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = {
      userId: 'admin-1',
      email: 'admin@example.com',
      orgId: 'org-1',
      isPlatformAdmin: false,
    };
    next();
  },
}));

vi.mock('../services/config.js', () => ({
  getConfigService: vi.fn().mockReturnValue({
    getConfig: vi.fn().mockResolvedValue(null),
    setConfig: vi.fn().mockResolvedValue(undefined),
  }),
  encryptAsync: vi.fn((text: string) => Promise.resolve(`enc:${text}`)),
  decryptAsync: vi.fn((text: string) => Promise.resolve(text.replace(/^enc:/, ''))),
}));

import { prisma } from '../lib/prisma.js';
import { encryptAsync } from '../services/config.js';
import request from 'supertest';
import express from 'express';
import { orgsRouter } from './orgs.js';
import { errorHandler } from '../middleware/error.js';

const mockPrisma = prisma as unknown as {
  orgMember: { findUnique: ReturnType<typeof vi.fn> };
  ldapDirectoryConfig: {
    findUnique: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
  };
};
const mockEncrypt = encryptAsync as unknown as ReturnType<typeof vi.fn>;

describe('LDAP configuration (F-P2-017)', () => {
  const app = express();
  app.use(express.json());
  app.use('/orgs', orgsRouter);
  app.use(errorHandler);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('encrypts bindPassword before storing', async () => {
    mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });
    mockPrisma.ldapDirectoryConfig.upsert.mockResolvedValue({
      orgId: 'org-1',
      url: 'ldaps://ldap.example.com',
      bindDn: 'cn=admin,dc=example,dc=com',
      bindPassword: 'enc:hunter2',
      baseDn: 'dc=example,dc=com',
    });

    const res = await request(app).put('/orgs/org-1/ldap').send({
      url: 'ldaps://ldap.example.com',
      bindDn: 'cn=admin,dc=example,dc=com',
      bindPassword: 'hunter2',
      baseDn: 'dc=example,dc=com',
    });

    expect(res.status).toBe(200);
    expect(res.body.config.bindPassword).toBeUndefined();
    expect(mockEncrypt).toHaveBeenCalledWith('hunter2');
    expect(mockPrisma.ldapDirectoryConfig.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ bindPassword: 'enc:hunter2' }),
        update: expect.objectContaining({ bindPassword: 'enc:hunter2' }),
      })
    );
  });

  it('omits bindPassword from GET response', async () => {
    mockPrisma.orgMember.findUnique.mockResolvedValue({ id: 'member-1', role: 'ADMIN' });
    mockPrisma.ldapDirectoryConfig.findUnique.mockResolvedValue({
      orgId: 'org-1',
      url: 'ldaps://ldap.example.com',
      bindDn: 'cn=admin,dc=example,dc=com',
      bindPassword: 'enc:hunter2',
      baseDn: 'dc=example,dc=com',
    });

    const res = await request(app).get('/orgs/org-1/ldap');
    expect(res.status).toBe(200);
    expect(res.body.config.bindPassword).toBeUndefined();
    expect(res.body.config.url).toBe('ldaps://ldap.example.com');
  });
});
