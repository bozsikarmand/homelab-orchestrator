import { Queue } from 'bullmq';
import { redis } from './redis.js';

export const jobQueue = new Queue('orchestrator-jobs', {
  connection: redis,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 1000,
    },
    removeOnComplete: {
      count: 100,
    },
    removeOnFail: {
      count: 50,
    },
  },
});
