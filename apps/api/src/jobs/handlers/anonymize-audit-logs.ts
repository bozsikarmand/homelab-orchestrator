import { auditLogRepository } from '../../repositories/auditLog.js';
import { organizationRepository } from '../../repositories/organization.js';
import { Job } from 'bullmq';
import { JobLogger } from '../log.js';

const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_MAX_RETENTION_DAYS = 365;

function resolveRetentionDays(orgSettings: unknown): number {
  const maxRetentionDays =
    Number(process.env.AUDIT_LOG_RETENTION_MAX_DAYS) || DEFAULT_MAX_RETENTION_DAYS;
  const orgValue = (orgSettings as Record<string, unknown> | undefined)?.auditLogRetentionDays;
  const orgDays = typeof orgValue === 'number' && Number.isFinite(orgValue) ? orgValue : undefined;
  const envDays = Number(process.env.AUDIT_LOG_RETENTION_DAYS) || DEFAULT_RETENTION_DAYS;
  const chosen = orgDays ?? envDays;
  return Math.min(Math.max(chosen, 1), maxRetentionDays);
}

export async function handleAnonymizeAuditLogs(job: Job): Promise<void> {
  const { jobId } = job.data as { jobId: string };
  const logger = new JobLogger(jobId);

  const orgs = await organizationRepository.findMany({
    select: { id: true, settings: true },
  });

  let totalAnonymized = 0;

  for (const org of orgs) {
    const retentionDays = resolveRetentionDays(org.settings);
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

    await logger.info(
      `Anonymizing audit logs for org ${org.id} older than ${retentionDays} days (before ${cutoff.toISOString()})`
    );

    const result = await auditLogRepository.updateMany({
      where: {
        orgId: org.id,
        createdAt: { lt: cutoff },
        OR: [
          { userEmail: { not: null } },
          { ipAddress: { not: null } },
          { userAgent: { not: null } },
        ],
      },
      data: {
        userEmail: null,
        ipAddress: null,
        userAgent: null,
      },
    });

    totalAnonymized += result.count;
  }

  await logger.info(`Anonymized ${totalAnonymized} audit log row(s)`);
}
