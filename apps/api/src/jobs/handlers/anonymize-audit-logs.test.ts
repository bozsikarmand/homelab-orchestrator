import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../repositories/auditLog.js', () => ({
  auditLogRepository: {
    updateMany: vi.fn().mockResolvedValue({ count: 0 }),
  },
}));

vi.mock('../../repositories/organization.js', () => ({
  organizationRepository: {
    findMany: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../log.js', () => ({
  JobLogger: vi.fn().mockImplementation(function () {
    return {
      info: vi.fn().mockResolvedValue(undefined),
      error: vi.fn().mockResolvedValue(undefined),
      warn: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

import { auditLogRepository } from '../../repositories/auditLog.js';
import { organizationRepository } from '../../repositories/organization.js';
import { handleAnonymizeAuditLogs } from './anonymize-audit-logs.js';

describe('handleAnonymizeAuditLogs (F-P6-008)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.AUDIT_LOG_RETENTION_DAYS;
    delete process.env.AUDIT_LOG_RETENTION_MAX_DAYS;
  });

  it('uses org-specific retention days', async () => {
    (organizationRepository.findMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'org-1', settings: { auditLogRetentionDays: 30 } },
      { id: 'org-2', settings: { auditLogRetentionDays: 90 } },
    ]);

    const job = { data: { jobId: 'anonymize-1' } } as any;
    await handleAnonymizeAuditLogs(job);

    expect(auditLogRepository.updateMany).toHaveBeenCalledTimes(2);
    const calls = (auditLogRepository.updateMany as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][0].where.orgId).toBe('org-1');
    expect(calls[1][0].where.orgId).toBe('org-2');

    const cutoff1 = calls[0][0].where.createdAt.lt as Date;
    const cutoff2 = calls[1][0].where.createdAt.lt as Date;
    expect(cutoff1.getTime()).toBeGreaterThan(cutoff2.getTime());
  });

  it('falls back to AUDIT_LOG_RETENTION_DAYS when org setting is absent', async () => {
    process.env.AUDIT_LOG_RETENTION_DAYS = '60';
    (organizationRepository.findMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'org-1', settings: {} },
    ]);

    const job = { data: { jobId: 'anonymize-2' } } as any;
    await handleAnonymizeAuditLogs(job);

    const cutoff = (auditLogRepository.updateMany as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0][0].where.createdAt.lt as Date;
    const expectedMs = 60 * 24 * 60 * 60 * 1000;
    expect(Date.now() - cutoff.getTime()).toBeGreaterThanOrEqual(expectedMs - 1000);
    expect(Date.now() - cutoff.getTime()).toBeLessThanOrEqual(expectedMs + 1000);
  });

  it('caps org retention to AUDIT_LOG_RETENTION_MAX_DAYS', async () => {
    process.env.AUDIT_LOG_RETENTION_MAX_DAYS = '90';
    (organizationRepository.findMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'org-1', settings: { auditLogRetentionDays: 365 } },
    ]);

    const job = { data: { jobId: 'anonymize-3' } } as any;
    await handleAnonymizeAuditLogs(job);

    const cutoff = (auditLogRepository.updateMany as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0][0].where.createdAt.lt as Date;
    const expectedMs = 90 * 24 * 60 * 60 * 1000;
    expect(Date.now() - cutoff.getTime()).toBeGreaterThanOrEqual(expectedMs - 1000);
    expect(Date.now() - cutoff.getTime()).toBeLessThanOrEqual(expectedMs + 1000);
  });
});
