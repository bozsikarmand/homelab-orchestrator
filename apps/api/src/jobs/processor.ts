import { Worker, Job } from 'bullmq';
import { redis } from '../lib/redis.js';
import { prisma } from '../lib/prisma.js';
import { emitJobStatus } from '../routes/events.js';
import { sendJobStatusEmail, initializeEmail } from '../services/email.js';
import { audit } from '../services/audit.js';

// Import job handlers
import { handleAdoptServer } from './handlers/adopt-server.js';
import { handleHardenServer } from './handlers/harden-server.js';
import { handleDeployService } from './handlers/deploy-service.js';
import { handleDestroyService } from './handlers/destroy-service.js';
import { handleStartService } from './handlers/start-service.js';
import { handleStopService } from './handlers/stop-service.js';
import { handleRestartService } from './handlers/restart-service.js';
import { handleRotateCredentials } from './handlers/rotate-credentials.js';

type JobHandler = (job: Job) => Promise<void>;

const handlers: Record<string, JobHandler> = {
  'adopt-server': handleAdoptServer,
  'harden-server': handleHardenServer,
  'deploy-service': handleDeployService,
  'destroy-service': handleDestroyService,
  'start-service': handleStartService,
  'stop-service': handleStopService,
  'restart-service': handleRestartService,
  'rotate-credentials': handleRotateCredentials,
};

// Track running jobs for cancellation
const runningJobs = new Map<string, { cancel: () => void }>();

export function cancelRunningJob(jobId: string): boolean {
  const entry = runningJobs.get(jobId);
  if (entry) {
    entry.cancel();
    runningJobs.delete(jobId);
    return true;
  }
  return false;
}

export function setupJobProcessor() {
  // Initialize email transport for notifications
  initializeEmail();

  const worker = new Worker(
    'orchestrator-jobs',
    async (job: Job) => {
      const handler = handlers[job.name];

      if (!handler) {
        throw new Error(`Unknown job type: ${job.name}`);
      }

      const { jobId, orgId } = job.data;

      // Register for cancellation
      let cancelled = false;
      runningJobs.set(jobId, {
        cancel: () => { cancelled = true; },
      });

      // Update job status to running (clear any error from previous attempt)
      await prisma.job.update({
        where: { id: jobId },
        data: {
          status: 'RUNNING',
          startedAt: new Date(),
          error: null,
        },
      });

      emitJobStatus(jobId, 'RUNNING');

      try {
        await handler(job);

        if (cancelled) {
          await prisma.job.update({
            where: { id: jobId },
            data: { status: 'CANCELLED', completedAt: new Date() },
          });
          // Mark associated service as FAILED so it doesn't block future deploys
          if (job.data.serviceId) {
            await prisma.service.updateMany({
              where: { id: job.data.serviceId, status: { in: ['PENDING', 'DEPLOYING'] } },
              data: { status: 'ERROR' },
            });
          }
          emitJobStatus(jobId, 'CANCELLED');
          await sendJobStatusEmail(jobId, 'CANCELLED');
          return;
        }

        // Mark job as completed
        await prisma.job.update({
          where: { id: jobId },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            progress: 100,
          },
        });

        emitJobStatus(jobId, 'COMPLETED');

        // Audit + email on success
        await audit({ orgId }, {
          action: 'SERVICE_DEPLOYED',
          resource: 'job',
          resourceId: jobId,
          details: { type: job.name, status: 'COMPLETED' },
        });

        await sendJobStatusEmail(jobId, 'COMPLETED');
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : 'Unknown error';

        // Mark job as failed
        await prisma.job.update({
          where: { id: jobId },
          data: {
            status: 'FAILED',
            completedAt: new Date(),
            error: errorMessage,
          },
        });

        // Mark associated service as ERROR so it doesn't block future deploys
        if (job.data.serviceId) {
          await prisma.service.updateMany({
            where: { id: job.data.serviceId, status: { in: ['PENDING', 'DEPLOYING'] } },
            data: { status: 'ERROR' },
          });
        }

        emitJobStatus(jobId, 'FAILED', { error: errorMessage });

        // Audit + email on failure
        await audit({ orgId }, {
          action: 'SERVICE_DEPLOYED',
          resource: 'job',
          resourceId: jobId,
          details: { type: job.name, status: 'FAILED' },
          error: errorMessage,
          success: false,
        });

        await sendJobStatusEmail(jobId, 'FAILED', errorMessage);
        throw err;
      } finally {
        runningJobs.delete(jobId);
      }
    },
    {
      connection: redis,
      concurrency: 5,
    },
  );

  worker.on('completed', (job) => {
    console.log(`Job ${job.name} completed: ${job.id}`);
  });

  worker.on('failed', (job, err) => {
    console.error(`Job ${job?.name} failed: ${job?.id}`, err);
  });

  console.log('Job processor started');
}
