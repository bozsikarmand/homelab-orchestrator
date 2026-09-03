import { jobRepository } from '../../repositories/job.js';
import { ldapDirectoryConfigRepository } from '../../repositories/ldapDirectoryConfig.js';
import { decryptAsync } from '../../services/config.js';
import { JobLogger } from '../log.js';

export async function handleLdapSync(job: {
  data: { jobId: string; orgId: string };
}): Promise<void> {
  const { jobId, orgId } = job.data;
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  const config = await ldapDirectoryConfigRepository.findUnique({ where: { orgId } });
  if (!config) {
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: 'LDAP config not found' },
    });
    return;
  }

  try {
    await logger.info(`Starting LDAP sync from ${config.url}`);
    // Decrypt bind password before use. The placeholder sync does not yet
    // connect to LDAP, but keeping the decrypt here ensures the field is
    // treated as encrypted storage going forward (F-P2-017).
    const bindPassword = config.bindPassword ? await decryptAsync(config.bindPassword) : '';
    // Placeholder for real LDAP query. In production this would connect via ldapts,
    // enumerate users/groups, and upsert OrgMember records with role mapping.
    const syncedCount = 0;

    await ldapDirectoryConfigRepository.update({
      where: { orgId },
      data: { lastSyncAt: new Date() },
    });

    await logger.info(`LDAP sync completed. ${syncedCount} members synced.`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
  } catch (err: any) {
    await logger.error(`LDAP sync failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
