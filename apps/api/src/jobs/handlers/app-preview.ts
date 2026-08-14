import { serviceRepository } from '../../repositories/service.js';
import { Job } from 'bullmq';
import { JobLogger } from '../log.js';
import { getConfigService } from '../../services/config.js';
import { deployApp, destroyPreview, postPreviewStatus } from '../../services/apps/deploy.js';

/**
 * Deploy or clean up a PR preview environment for an "app" service.
 *
 * Payload: { serviceId, pr, refspec, sha, action: 'deploy' | 'cleanup', provider: 'github' | 'gitlab' }
 */
export async function handleAppPreview(job: Job): Promise<void> {
  const { jobId, serviceId, pr, refspec, action, provider, sha } = job.data;
  const logger = new JobLogger(jobId);

  if (action === 'cleanup') {
    await destroyPreview(serviceId, String(pr), logger);
    return;
  }

  const configService = getConfigService();
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');
  const orgDomain = await configService.getOrgDomain(service.orgId);

  const id8 = serviceId.slice(-8);
  const hostname = `pr-${pr}-app-${id8}.${orgDomain}`;
  await logger.info(`Deploying preview for PR #${pr}...`);

  // Report pending status to GitHub/GitLab if configured.
  await postPreviewStatus(service, provider, sha, 'pending', hostname, logger);

  try {
    await deployApp(serviceId, logger, {
      refspec,
      refBranch: `pr-${pr}`,
      suffix: `-pr${pr}`,
      hostname,
      freshPort: true,
      jobId,
    });

    await postPreviewStatus(service, provider, sha, 'success', hostname, logger);
  } catch (err: any) {
    await postPreviewStatus(service, provider, sha, 'failure', hostname, logger, err.message);
    throw err;
  }
}
