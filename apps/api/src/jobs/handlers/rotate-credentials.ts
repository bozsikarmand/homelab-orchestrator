import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import { getOpenBaoClient } from '../../services/openbao.js';
import { getOpenBaoDatabaseService } from '../../services/openbao-database.js';
import { JobLogger } from '../log.js';

/**
 * Rotate credentials for a deployed service.
 *
 * Strategy:
 * 1. If the service has a registered Database Engine connection → rotate root credentials
 * 2. Fallback: generate new passwords and update KV secrets (does NOT update the actual DB)
 */
export async function handleRotateCredentials(job: Job): Promise<void> {
  const { jobId, serviceId } = job.data;
  const logger = new JobLogger(jobId);

  const service = await prisma.service.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');

  await logger.info(`Rotating credentials for service: ${service.name}`);
  await logger.progress(10);

  const bao = await getOpenBaoClient();
  if (!bao) {
    throw new Error('OpenBao not available — cannot rotate credentials');
  }

  const health = await bao.healthCheck();
  if (!health.healthy) {
    throw new Error('OpenBao is not healthy');
  }

  await logger.progress(30);

  // Try Database Engine rotation (preferred — rotates actual DB passwords)
  const dbService = await getOpenBaoDatabaseService();
  if (dbService) {
    const connName = `svc-${serviceId}-oracle`;
    try {
      await dbService.rotateRootCredentials(connName);
      await logger.info('Root credentials rotated via Database Secret Engine');
      await logger.progress(100);
      return;
    } catch {
      await logger.info('No Database Engine connection found, trying PostgreSQL...');
    }

    const pgConnName = `svc-${serviceId}-postgres`;
    try {
      await dbService.rotateRootCredentials(pgConnName);
      await logger.info('Root credentials rotated via Database Secret Engine (PostgreSQL)');
      await logger.progress(100);
      return;
    } catch {
      await logger.info('No Database Engine connection — falling back to KV rotation');
    }
  }

  await logger.progress(50);

  // Fallback: regenerate password-type secrets in KV
  const { randomBytes } = await import('crypto');
  const secrets = await bao.readServiceSecrets(service.catalogSlug, serviceId);

  if (!secrets || Object.keys(secrets).length === 0) {
    throw new Error('No secrets found for this service');
  }

  let rotatedCount = 0;
  const updatedSecrets = { ...secrets };

  for (const [key, _value] of Object.entries(secrets)) {
    // Only rotate password-like keys (not postDeploy-collected metadata)
    if (key.startsWith('_postdeploy_')) continue;

    updatedSecrets[key] = randomBytes(18).toString('base64url').substring(0, 24);
    rotatedCount++;
  }

  await bao.writeServiceSecrets(service.catalogSlug, serviceId, updatedSecrets);
  await logger.info(`Rotated ${rotatedCount} secret(s) in OpenBao KV`);
  await logger.info('NOTE: KV-only rotation does not update running database passwords. Use Database Engine for live rotation.');

  await logger.progress(100);
}
