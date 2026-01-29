import { Worker, Job } from 'bullmq';
import { redis } from '../lib/redis.js';
import { prisma } from '../lib/prisma.js';

// Import job handlers
import { handleAdoptServer } from './handlers/adopt-server.js';
import { handleHardenServer } from './handlers/harden-server.js';
import { handleDeployService } from './handlers/deploy-service.js';
import { handleDestroyService } from './handlers/destroy-service.js';
import { handleStartService } from './handlers/start-service.js';
import { handleStopService } from './handlers/stop-service.js';

type JobHandler = (job: Job) => Promise<void>;

const handlers: Record<string, JobHandler> = {
  'adopt-server': handleAdoptServer,
  'harden-server': handleHardenServer,
  'deploy-service': handleDeployService,
  'destroy-service': handleDestroyService,
  'start-service': handleStartService,
  'stop-service': handleStopService,
};

export function setupJobProcessor() {
  const worker = new Worker(
    'orchestrator-jobs',
    async (job: Job) => {
      const handler = handlers[job.name];

      if (!handler) {
        throw new Error(`Unknown job type: ${job.name}`);
      }

      const { jobId } = job.data;

      // Update job status to running
      await prisma.job.update({
        where: { id: jobId },
        data: {
          status: 'RUNNING',
          startedAt: new Date(),
        },
      });

      try {
        await handler(job);

        // Mark job as completed
        await prisma.job.update({
          where: { id: jobId },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            progress: 100,
          },
        });
      } catch (err) {
        // Mark job as failed
        await prisma.job.update({
          where: { id: jobId },
          data: {
            status: 'FAILED',
            completedAt: new Date(),
            error: err instanceof Error ? err.message : 'Unknown error',
          },
        });
        throw err;
      }
    },
    {
      connection: redis,
      concurrency: 5,
    }
  );

  worker.on('completed', (job) => {
    console.log(`Job ${job.name} completed: ${job.id}`);
  });

  worker.on('failed', (job, err) => {
    console.error(`Job ${job?.name} failed: ${job?.id}`, err);
  });

  console.log('Job processor started');
}
