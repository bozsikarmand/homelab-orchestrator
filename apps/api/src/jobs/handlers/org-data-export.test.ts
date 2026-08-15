import { vi, describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs/promises';
import crypto from 'crypto';

const tmpDir = path.join(os.tmpdir(), `homelab-export-test-${Date.now()}`);

vi.mock('../../repositories/organization.js', () => ({
  organizationRepository: { findUnique: vi.fn() },
}));
vi.mock('../../repositories/orgMember.js', () => ({
  orgMemberRepository: { findMany: vi.fn() },
}));
vi.mock('../../repositories/server.js', () => ({
  serverRepository: { findMany: vi.fn() },
}));
vi.mock('../../repositories/provider.js', () => ({
  providerRepository: { findMany: vi.fn() },
}));
vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { findMany: vi.fn() },
}));
vi.mock('../../repositories/auditLog.js', () => ({
  auditLogRepository: { findMany: vi.fn() },
}));
vi.mock('../../repositories/job.js', () => ({
  jobRepository: {
    update: vi.fn().mockResolvedValue({}),
  },
}));

import { organizationRepository } from '../../repositories/organization.js';
import { orgMemberRepository } from '../../repositories/orgMember.js';
import { serverRepository } from '../../repositories/server.js';
import { providerRepository } from '../../repositories/provider.js';
import { serviceRepository } from '../../repositories/service.js';
import { auditLogRepository } from '../../repositories/auditLog.js';
import { jobRepository } from '../../repositories/job.js';

const mocks = {
  organization: organizationRepository as unknown as { findUnique: ReturnType<typeof vi.fn> },
  orgMember: orgMemberRepository as unknown as { findMany: ReturnType<typeof vi.fn> },
  server: serverRepository as unknown as { findMany: ReturnType<typeof vi.fn> },
  provider: providerRepository as unknown as { findMany: ReturnType<typeof vi.fn> },
  service: serviceRepository as unknown as { findMany: ReturnType<typeof vi.fn> },
  auditLog: auditLogRepository as unknown as { findMany: ReturnType<typeof vi.fn> },
  job: jobRepository as unknown as { update: ReturnType<typeof vi.fn> },
};

async function decryptExport(filePath: string, keyB64: string): Promise<unknown> {
  const data = await fs.readFile(filePath);
  const iv = data.subarray(0, 16);
  const authTag = data.subarray(16, 32);
  const ciphertext = data.subarray(32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(keyB64, 'base64'), iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf-8'));
}

describe('handleOrgDataExport (F-P3-001 / F-P3-002)', () => {
  let handleOrgDataExport: typeof import('./org-data-export.js').handleOrgDataExport;
  let redactSensitive: typeof import('./org-data-export.js').redactSensitive;

  beforeAll(async () => {
    process.env.DATA_EXPORTS_DIR = tmpDir;
    const mod = await import('./org-data-export.js');
    handleOrgDataExport = mod.handleOrgDataExport;
    redactSensitive = mod.redactSensitive;
    await fs.mkdir(tmpDir, { recursive: true });
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    const files = await fs.readdir(tmpDir).catch(() => [] as string[]);
    await Promise.all(
      files.map((f) => fs.rm(path.join(tmpDir, f), { recursive: true, force: true }))
    );
  });

  it('redacts sensitive fields before writing the archive', async () => {
    mocks.organization.findUnique.mockResolvedValue({ id: 'org-a', name: 'Acme' });
    mocks.orgMember.findMany.mockResolvedValue([
      {
        id: 'member-1',
        user: { id: 'user-1', email: 'a@example.com', passwordHash: 'super-secret-hash' },
      },
    ]);
    mocks.server.findMany.mockResolvedValue([{ id: 'srv-1', name: 'srv' }]);
    mocks.provider.findMany.mockResolvedValue([
      {
        id: 'prov-1',
        name: 'Proxmox',
        credentials: { apiToken: 'test', user: 'root' },
      },
    ]);
    mocks.service.findMany.mockResolvedValue([
      {
        id: 'svc-1',
        name: 'app',
        credentials: 'encrypted-blob',
        config: { hostname: 'app.example.com', adminPassword: 'hunter2' },
      },
    ]);
    mocks.auditLog.findMany.mockResolvedValue([]);

    const job = { data: { orgId: 'org-a', jobId: 'job-123' } } as any;
    await handleOrgDataExport(job);

    expect(mocks.job.update).toHaveBeenCalledTimes(2);
    const completedCall = mocks.job.update.mock.calls.find(
      (call: any) => call[0].data.status === 'COMPLETED'
    );
    expect(completedCall).toBeDefined();
    const result = completedCall![0].data.result;
    expect(result.encrypted).toBe(true);
    expect(result.encryptionKey).toBeDefined();

    const exported = (await decryptExport(result.archivePath, result.encryptionKey)) as any;
    expect(exported.organization.name).toBe('Acme');
    expect(exported.members[0].user.passwordHash).toBe('[REDACTED]');
    expect(exported.providers[0].credentials).toBe('[REDACTED]');
    expect(exported.services[0].credentials).toBe('[REDACTED]');
    expect(exported.services[0].config.adminPassword).toBe('[REDACTED]');
    expect(exported.services[0].config.hostname).toBe('app.example.com');
  });

  it('writes an AES-256-GCM encrypted file with restricted permissions', async () => {
    mocks.organization.findUnique.mockResolvedValue({ id: 'org-a', name: 'Acme' });
    mocks.orgMember.findMany.mockResolvedValue([]);
    mocks.server.findMany.mockResolvedValue([]);
    mocks.provider.findMany.mockResolvedValue([]);
    mocks.service.findMany.mockResolvedValue([]);
    mocks.auditLog.findMany.mockResolvedValue([]);

    const job = { data: { orgId: 'org-a', jobId: 'job-enc' } } as any;
    await handleOrgDataExport(job);

    const completedCall = mocks.job.update.mock.calls.find(
      (call: any) => call[0].data.status === 'COMPLETED'
    );
    const result = completedCall![0].data.result;
    const stats = await fs.stat(result.archivePath);
    // eslint-disable-next-line no-bitwise
    expect(stats.mode & 0o777).toBe(0o600);

    const raw = await fs.readFile(result.archivePath);
    expect(raw.toString('utf-8').includes('Acme')).toBe(false);

    const exported = await decryptExport(result.archivePath, result.encryptionKey);
    expect((exported as any).organization.name).toBe('Acme');
  });

  it('redactSensitive handles nested objects and arrays', () => {
    const input = {
      name: 'ok',
      apiKey: 'secret',
      list: [{ token: 'test' }, { token: 'test' }],
      nested: { password: 'pw', keep: 'value' },
    };
    const out = redactSensitive(input) as any;
    expect(out.apiKey).toBe('[REDACTED]');
    expect(out.list[0].token).toBe('[REDACTED]');
    expect(out.nested.password).toBe('[REDACTED]');
    expect(out.nested.keep).toBe('value');
  });

  it('streams audit logs in chunks without loading all into memory (F-P7-002)', async () => {
    mocks.organization.findUnique.mockResolvedValue({ id: 'org-a', name: 'Acme' });
    mocks.orgMember.findMany.mockResolvedValue([]);
    mocks.server.findMany.mockResolvedValue([]);
    mocks.provider.findMany.mockResolvedValue([]);
    mocks.service.findMany.mockResolvedValue([]);
    mocks.auditLog.findMany
      .mockResolvedValueOnce([
        { id: 'log-1', action: 'LOGIN', details: { token: 'test' } },
        { id: 'log-2', action: 'LOGOUT' },
      ])
      .mockResolvedValueOnce([{ id: 'log-3', action: 'DEPLOY' }])
      .mockResolvedValueOnce([]);

    const job = { data: { orgId: 'org-a', jobId: 'job-stream' } } as any;
    await handleOrgDataExport(job);

    const completedCall = mocks.job.update.mock.calls.find(
      (call: any) => call[0].data.status === 'COMPLETED'
    );
    expect(completedCall).toBeDefined();
    const result = completedCall![0].data.result;

    const exported = (await decryptExport(result.archivePath, result.encryptionKey)) as any;
    expect(exported.auditLogs).toHaveLength(3);
    expect(exported.auditLogs[0].details.token).toBe('[REDACTED]');
    expect(exported.auditLogs[2].action).toBe('DEPLOY');
  });
});
