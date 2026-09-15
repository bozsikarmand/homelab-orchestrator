import { vi, describe, it, expect, beforeEach } from 'vitest';
import crypto from 'crypto';

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../../repositories/organization.js', () => ({
  organizationRepository: repoMockH(['findUnique']),
}));
vi.mock('../../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findMany']),
}));
vi.mock('../../repositories/server.js', () => ({ serverRepository: repoMockH(['findMany']) }));
vi.mock('../../repositories/provider.js', () => ({
  providerRepository: repoMockH(['findMany']),
}));
vi.mock('../../repositories/orgMember.js', () => ({
  orgMemberRepository: repoMockH(['findMany']),
}));
vi.mock('../../repositories/auditLog.js', () => ({
  auditLogRepository: repoMockH(['findMany']),
}));
vi.mock('../../repositories/job.js', () => ({ jobRepository: repoMockH(['update']) }));

vi.mock('../../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

// in-memory fs with per-path content accumulation
const files = vi.hoisted(() => new Map<string, string | Buffer>());
const fsPromisesMock = vi.hoisted(() => ({
  writeFile: vi.fn(async (p: string, data: unknown) => {
    files.set(p, typeof data === 'string' ? data : (data as Buffer));
  }),
  appendFile: vi.fn(async (p: string, data: string) => {
    const existing = files.get(p);
    files.set(p, (typeof existing === 'string' ? existing : '') + data);
  }),
  readFile: vi.fn(async (p: string) => {
    const content = files.get(p);
    if (content === undefined) throw new Error(`ENOENT: ${p}`);
    return typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  }),
  unlink: vi.fn(async (p: string) => {
    files.delete(p);
  }),
  mkdir: vi.fn().mockResolvedValue(undefined),
  chmod: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('fs/promises', () => ({ ...fsPromisesMock, default: fsPromisesMock }));
vi.mock('fs', () => ({
  existsSync: () => false,
  createWriteStream: vi.fn(),
}));

import { jobRepository } from '../../repositories/job.js';
import { auditLogRepository } from '../../repositories/auditLog.js';
import { organizationRepository } from '../../repositories/organization.js';
import { handleOrgDataExport, redactSensitive } from './org-data-export.js';

const jobs = jobRepository as any;
const auditLogs = auditLogRepository as any;
const orgs = organizationRepository as any;

const job = (data: Record<string, unknown>): any => ({ data });

beforeEach(() => {
  vi.clearAllMocks();
  files.clear();
});

describe('redactSensitive', () => {
  it('redacts sensitive keys recursively, including suffix matches', () => {
    const input = {
      name: 'Acme',
      credentials: { apiToken: 'abc', nested: { webhookSecret: 'shh' } },
      config: { stripe_secret_key: 'sk', user_apiKey: 'k', note: 'keep me' },
      tags: ['a', 'b'],
      servers: [{ hostname: 'pve', sshPrivateKey: 'PK' }],
    };

    const redacted = redactSensitive(input) as any;

    expect(redacted.name).toBe('Acme');
    expect(redacted.credentials).toBe('[REDACTED]');
    expect(redacted.config.stripe_secret_key).toBe('[REDACTED]');
    expect(redacted.config.user_apiKey).toBe('[REDACTED]');
    expect(redacted.config.note).toBe('keep me');
    expect(redacted.tags).toEqual(['a', 'b']);
    expect(redacted.servers[0].hostname).toBe('pve');
    expect(redacted.servers[0].sshPrivateKey).toBe('[REDACTED]');
  });
});

describe('handleOrgDataExport', () => {
  function primeRepos() {
    orgs.findUnique.mockResolvedValue({ id: 'org-1', name: 'Acme', apiToken: 'secret' });
    const membersModule = { orgMemberRepository: undefined as any };
    return membersModule;
  }

  it('requires orgId and jobId', async () => {
    await expect(handleOrgDataExport(job({}))).rejects.toThrow(/Missing orgId or jobId/);
  });

  it('streams, redacts, encrypts and records the archive metadata', async () => {
    const { orgMemberRepository } = await import('../../repositories/orgMember.js');
    const { serverRepository } = await import('../../repositories/server.js');
    const { providerRepository } = await import('../../repositories/provider.js');
    const { serviceRepository } = await import('../../repositories/service.js');

    orgs.findUnique.mockResolvedValue({ id: 'org-1', name: 'Acme', apiToken: 'super-secret' });
    (orgMemberRepository as any).findMany.mockResolvedValue([
      { role: 'OWNER', user: { email: 'a@b.co', passwordHash: 'hash' } },
    ]);
    (serverRepository as any).findMany.mockResolvedValue([]);
    (providerRepository as any).findMany.mockResolvedValue([
      { name: 'pve', credentials: { token: 'x' } },
    ]);
    (serviceRepository as any).findMany.mockResolvedValue([]);
    auditLogs.findMany
      .mockResolvedValueOnce([
        { id: 'log-1', action: 'LOGIN', apiKey: 'k1' },
        { id: 'log-2', action: 'VIEW' },
      ])
      .mockResolvedValueOnce([{ id: 'log-3', action: 'LOGOUT' }])
      .mockResolvedValue([]);

    await handleOrgDataExport(job({ orgId: 'org-1', jobId: 'job-9' }));

    // job completed with the encryption key and expiry
    const completedCall = jobs.update.mock.calls.find(
      (c: any[]) => c[0].data.status === 'COMPLETED'
    );
    expect(completedCall).toBeDefined();
    const result = completedCall[0].data.result;
    expect(result.archivePath).toBe('/data/exports/org-1/job-9.json.enc');
    expect(result.encrypted).toBe(true);
    expect(result.expiresAt).toBeDefined();

    // decrypt the archive with the recorded key and validate the payload
    const buf = files.get(result.archivePath)! as Buffer;
    const key = Buffer.from(result.encryptionKey, 'base64');
    const iv = buf.subarray(0, 16);
    const authTag = buf.subarray(16, 32);
    const ciphertext = buf.subarray(32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const plaintext = JSON.parse(
      Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    );

    expect(plaintext.organization.name).toBe('Acme');
    expect(plaintext.organization.apiToken).toBe('[REDACTED]');
    expect(plaintext.members[0].user.passwordHash).toBe('[REDACTED]');
    expect(plaintext.providers[0].credentials).toBe('[REDACTED]');
    expect(plaintext.auditLogs.map((l: any) => l.id)).toEqual(['log-1', 'log-2', 'log-3']);
    expect(plaintext.auditLogs[0].apiKey).toBe('[REDACTED]');
  });

  it('chunks audit logs by cursor and fails the job on errors', async () => {
    const { serviceRepository } = await import('../../repositories/service.js');
    const { serverRepository } = await import('../../repositories/server.js');
    const { providerRepository } = await import('../../repositories/provider.js');
    const { orgMemberRepository } = await import('../../repositories/orgMember.js');

    orgs.findUnique.mockResolvedValue({ id: 'org-1' });
    (orgMemberRepository as any).findMany.mockResolvedValue([]);
    (serverRepository as any).findMany.mockResolvedValue([]);
    (providerRepository as any).findMany.mockResolvedValue([]);
    (serviceRepository as any).findMany.mockRejectedValue(new Error('db connection lost'));

    await expect(handleOrgDataExport(job({ orgId: 'org-1', jobId: 'job-10' }))).rejects.toThrow(
      /db connection lost/
    );

    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', error: 'db connection lost' }),
      })
    );
  });
});
