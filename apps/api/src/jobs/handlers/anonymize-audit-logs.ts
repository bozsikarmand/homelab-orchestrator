import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import { JobLogger } from '../log.js';

const DEFAULT_RETENTION_DAYS = 90;

export async function handleAnonymizeAuditLogs(job: Job): Promise<void> {
  const { jobId } = job.data as { jobId: string };
  const logger = new JobLogger(jobId);

  const retentionDays = Number(process.env.AUDIT_LOG_RETENTION_DAYS) || DEFAULT_RETENTION_DAYS;
  if (retentionDays <= 0) {
    await logger.info('Audit log anonymization disabled (AUDIT_LOG_RETENTION_DAYS <= 0)');
    return;
  }

  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  await logger.info(`Anonymizing audit logs older than ${retentionDays} days (before ${cutoff.toISOString()})`);

  const result = await prisma.auditLog.updateMany({
    where: {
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

  await logger.info(`Anonymized ${result.count} audit log row(s)`);
}
