import { jobRepository } from '../../repositories/job.js';
import { Job } from 'bullmq';
import { executeRotationPlan, type RotationStepId } from '../../services/unified-rotation.js';
import { JobLogger } from '../log.js';

export interface RotateAllSecretsPayload {
  jobId: string;
  steps: RotationStepId[];
  manualValues: Record<string, string>;
}

/**
 * Job handler for the unified "Rotate all secrets" flow.
 *
 * The worker framework in processor.ts is responsible for marking the job as
 * RUNNING, COMPLETED or FAILED. This handler only performs the actual rotation
 * steps and writes progress/logs. On failure it throws so the worker records
 * the job as FAILED; the partial result is stored in the job's `result` field.
 */
export async function handleRotateAllSecrets(job: Job): Promise<void> {
  const payload = job.data as RotateAllSecretsPayload;
  const { jobId, steps, manualValues = {} } = payload;

  const logger = new JobLogger(jobId);

  await logger.info(`Starting unified secret rotation for ${steps.length} step(s)`);

  const result = await executeRotationPlan(steps, manualValues, logger);

  // Persist partial or full result into the job record for the UI to read.
  const { prisma } = await import('../../lib/prisma.js');
  await jobRepository.update({
    where: { id: jobId },
    data: { result: result as any },
  });

  if (result.failedStep) {
    throw new Error(
      `Rotation failed at step "${result.failedStep.name}": ${result.error}`,
    );
  }

  await logger.info('Unified secret rotation completed successfully');
}
