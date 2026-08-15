import { Job } from 'bullmq';
import { writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import { organizationRepository } from '../../repositories/organization.js';
import { serviceRepository } from '../../repositories/service.js';
import { serverRepository } from '../../repositories/server.js';
import { providerRepository } from '../../repositories/provider.js';
import { orgMemberRepository } from '../../repositories/orgMember.js';
import { auditLogRepository } from '../../repositories/auditLog.js';
import { jobRepository } from '../../repositories/job.js';
import { logger } from '../../lib/logger.js';

const EXPORTS_DIR = process.env.DATA_EXPORTS_DIR || '/data/exports';

interface ExportData {
  exportedAt: string;
  organization: unknown;
  members: unknown[];
  servers: unknown[];
  providers: unknown[];
  services: unknown[];
  auditLogs: unknown[];
}

export async function handleOrgDataExport(job: Job): Promise<void> {
  const { orgId, jobId } = job.data as { orgId: string; jobId: string };
  if (!orgId || !jobId) {
    throw new Error('Missing orgId or jobId in export job payload');
  }

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  try {
    const [
      organization,
      members,
      servers,
      providers,
      services,
      auditLogs,
    ] = await Promise.all([
      organizationRepository.findUnique({ where: { id: orgId } }),
      orgMemberRepository.findMany({ where: { orgId }, include: { user: true } }),
      serverRepository.findMany({ where: { orgId } }),
      providerRepository.findMany({ where: { orgId } }),
      serviceRepository.findMany({ where: { orgId }, include: { server: true } }),
      auditLogRepository.findMany({ where: { orgId }, orderBy: { createdAt: 'desc' }, take: 10000 }),
    ]);

    const exportData: ExportData = {
      exportedAt: new Date().toISOString(),
      organization,
      members,
      servers,
      providers,
      services,
      auditLogs,
    };

    const orgDir = path.join(EXPORTS_DIR, orgId);
    if (!existsSync(orgDir)) {
      await mkdir(orgDir, { recursive: true });
    }

    const archivePath = path.join(orgDir, `${jobId}.json`);
    await writeFile(archivePath, JSON.stringify(exportData, null, 2));

    await jobRepository.update({
      where: { id: jobId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        progress: 100,
        result: { archivePath },
      },
    });

    logger.info(`Org data export completed: ${archivePath}`);
  } catch (err) {
    logger.error('Org data export failed:', err);
    await jobRepository.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        error: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  }
}
