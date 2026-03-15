import { Job } from 'bullmq';
import { prisma } from '../../lib/prisma.js';
import { getOpenBaoClient } from '../../services/openbao.js';
import { getOpenBaoDatabaseService } from '../../services/openbao-database.js';
import { JobLogger } from '../log.js';

/**
 * Rotate credentials for a deployed service via the Database Secret Engine.
 *
 * Only Database Engine rotation is supported — it rotates the actual DB root password
 * so nobody (including us) knows it afterward. KV-only rotation is intentionally
 * not offered because it would update the stored password without changing the
 * actual database password, creating a dangerous mismatch.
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

  const dbService = await getOpenBaoDatabaseService();
  if (!dbService) {
    throw new Error('Database Secret Engine not available — credential rotation requires it');
  }

  // Try Oracle connection first, then PostgreSQL
  const oracleConn = `svc-${serviceId}-oracle`;
  const pgConn = `svc-${serviceId}-postgres`;

  let rotated = false;

  try {
    await dbService.rotateRootCredentials(oracleConn);
    await logger.info('Oracle root credentials rotated via Database Secret Engine');
    rotated = true;
  } catch {
    // Not an Oracle service — try PostgreSQL
  }

  if (!rotated) {
    try {
      await dbService.rotateRootCredentials(pgConn);
      await logger.info('PostgreSQL root credentials rotated via Database Secret Engine');
      rotated = true;
    } catch {
      // Not a PostgreSQL service either
    }
  }

  if (!rotated) {
    throw new Error(
      'No Database Engine connection registered for this service. ' +
      'Register the database with OpenBao Database Engine first (deploy with enable_database_engine=true).',
    );
  }

  await logger.progress(100);
}
