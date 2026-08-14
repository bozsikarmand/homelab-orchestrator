import { serviceRepository } from '../../repositories/service.js';
import { Job } from 'bullmq';
import { getSecretRotationService } from '../../services/secret-rotation.js';
import type { VmTarget } from '../../services/secret-rotation.js';
import { JobLogger } from '../log.js';

export interface RotateCredentialsPayload {
  jobId: string;
  serviceId?: string;
  rotationType: 'database-root' | 'openbao-root' | 'kv-secret' | 'openbao-service-token';
  // kv-secret specific
  path?: string;
  key?: string;
  newValue?: string;
  vmTargets?: Array<VmTarget & { tokenFilePath?: string }>;
  jumpHost?: string;
  // openbao-service-token specific
  policyName?: string;
  displayName?: string;
  ttl?: string;
  tokenFilePath?: string;
}

/**
 * Rotate credentials/secrets for a service or global target.
 *
 * Supported rotation types:
 * - database-root: rotate DB root password via OpenBao Database Secret Engine
 * - openbao-root: rotate the OpenBao root token stored in system_config
 * - kv-secret: update a value in OpenBao KV and refresh it on VMs
 * - openbao-service-token: create a new scoped OpenBao token and push it to VMs
 */
export async function handleRotateCredentials(job: Job): Promise<void> {
  const payload = job.data as RotateCredentialsPayload;
  const { jobId, serviceId, rotationType = 'database-root' } = payload;
  const logger = new JobLogger(jobId);
  const rotation = getSecretRotationService();

  await logger.info(`Starting credential rotation: ${rotationType}`);
  await logger.progress(10);

  if (rotationType === 'openbao-root') {
    const result = await rotation.rotateOpenBaoRootToken();
    await logger.info(`OpenBao root token rotated: ${result.newTokenPrefix}`);
    await logger.progress(100);
    return;
  }

  if (rotationType === 'kv-secret') {
    if (!payload.path || !payload.key) {
      throw new Error('KV rotation requires "path" and "key"');
    }
    if (payload.newValue === undefined) {
      throw new Error('KV rotation requires "newValue"');
    }

    await rotation.rotateKvSecret({
      path: payload.path,
      key: payload.key,
      newValue: payload.newValue,
      jumpHost: payload.jumpHost,
      vmTargets: payload.vmTargets,
    });
    await logger.info(`KV secret rotated: ${payload.path}/${payload.key}`);
    await logger.progress(100);
    return;
  }

  if (rotationType === 'openbao-service-token') {
    if (!payload.policyName || !payload.displayName) {
      throw new Error('Service token rotation requires "policyName" and "displayName"');
    }
    if (!payload.vmTargets || payload.vmTargets.length === 0) {
      throw new Error('Service token rotation requires at least one VM target');
    }

    const result = await rotation.rotateOpenBaoServiceToken({
      policyName: payload.policyName,
      displayName: payload.displayName,
      ttl: payload.ttl,
      jumpHost: payload.jumpHost,
      vmTargets: payload.vmTargets.map((t) => ({
        ...t,
        tokenFilePath: t.tokenFilePath || payload.tokenFilePath!,
      })),
    });
    await logger.info(`OpenBao service token rotated: ${result.newTokenPrefix}`);
    await logger.progress(100);
    return;
  }

  // database-root (default, backwards compatible)
  if (!serviceId) {
    throw new Error('Database root rotation requires a serviceId');
  }

  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');

  await logger.info(`Rotating database root credentials for service: ${service.name}`);
  await logger.progress(30);

  await rotation.rotateDatabaseRoot(serviceId);
  await logger.info('Database root credentials rotated via Database Secret Engine');
  await logger.progress(100);
}
