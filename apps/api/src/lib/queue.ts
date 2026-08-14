import { Queue } from 'bullmq';
import { redis } from './redis.js';
import { reqContext } from '../middleware/requestLogger.js';

const internalQueue = new Queue('orchestrator-jobs', {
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

/**
 * Proxy around the BullMQ queue that automatically forwards the current
 * request correlation ID into the job payload. This lets job logs and worker
 * logs be traced back to the originating HTTP request without changing every
 * call site.
 */
export const jobQueue = new Proxy(internalQueue, {
  get(target, prop) {
    const value = (target as any)[prop];
    if (prop === 'add' && typeof value === 'function') {
      return async (name: string, data?: Record<string, unknown>, opts?: unknown) => {
        const ctx = reqContext.getStore();
        const dataWithCorrelation = { ...(data || {}), correlationId: ctx?.reqId };
        return value.call(target, name, dataWithCorrelation, opts);
      };
    }
    if (typeof value === 'function') {
      return value.bind(target);
    }
    return value;
  },
});
