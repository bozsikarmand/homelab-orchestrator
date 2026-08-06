import { prisma } from '../../lib/prisma.js';
import { JobLogger } from '../log.js';

export async function handleLdapSync(job: { data: { jobId: string; orgId: string } }): Promise<void> {
  const { jobId, orgId } = job.data;
  const logger = new JobLogger(jobId);

  await prisma.job.update({ where: { id: jobId }, data: { status: 'RUNNING', startedAt: new Date() } });

  const config = await prisma.ldapDirectoryConfig.findUnique({ where: { orgId } });
  if (!config) {
    await prisma.job.update({ where: { id: jobId }, data: { status: 'FAILED', completedAt: new Date(), error: 'LDAP config not found' } });
    return;
  }

  try {
    await logger.info(`Starting LDAP sync from ${config.url}`);
    // Placeholder for real LDAP query. In production this would connect via ldapts,
    // enumerate users/groups, and upsert OrgMember records with role mapping.
    const syncedCount = 0;

    await prisma.ldapDirectoryConfig.update({
      where: { orgId },
      data: { lastSyncAt: new Date() },
    });

    await logger.info(`LDAP sync completed. ${syncedCount} members synced.`);
    await prisma.job.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
  } catch (err: any) {
    await logger.error(`LDAP sync failed: ${err.message}`);
    await prisma.job.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
