import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import { JobLogger } from '../log.js';
import { getConfigService } from '../../services/config.js';
import { deployApp, destroyPreview } from '../../services/apps/deploy.js';

/**
 * Deploy or clean up a PR preview environment for an "app" service.
 *
 * Payload: { serviceId, pr, refspec, sha, action: 'deploy' | 'cleanup', provider: 'github' | 'gitlab' }
 */
export async function handleAppPreview(job: Job): Promise<void> {
  const { jobId, serviceId, pr, refspec, action } = job.data;
  const logger = new JobLogger(jobId);

  if (action === 'cleanup') {
    await destroyPreview(serviceId, String(pr), logger);
    return;
  }

  const configService = getConfigService();
  const service = await prisma.service.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');
  const orgDomain = await configService.getOrgDomain(service.orgId);

  const id8 = serviceId.slice(-8);
  await logger.info(`Deploying preview for PR #${pr}...`);

  await deployApp(serviceId, logger, {
    refspec,
    refBranch: `pr-${pr}`,
    suffix: `-pr${pr}`,
    hostname: `pr-${pr}-app-${id8}.${orgDomain}`,
    freshPort: true,
  });
}
