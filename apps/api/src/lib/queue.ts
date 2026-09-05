import { Queue } from 'bullmq';
import { redis } from './redis.js';
import { reqContext } from '../middleware/requestLogger.js';

const defaultJobOptions = {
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
};

// Hash tags ({...}) are required so BullMQ's keys for each queue map to a
// single Redis Cluster slot; without them CROSSSLOT errors break every job.
const fastQueue = new Queue('{orchestrator-jobs-fast}', {
  connection: redis,
  defaultJobOptions,
});

const slowQueue = new Queue('{orchestrator-jobs-slow}', {
  connection: redis,
  defaultJobOptions,
});

const SLOW_JOB_TYPES = new Set([
  'deploy-service',
  'destroy-service',
  'start-service',
  'stop-service',
  'restart-service',
  'backup-create',
  'backup-restore',
  'backup-replication',
  'backup-verify',
  'backup-restore-drill',
  'adopt-server',
  'harden-server',
  'server-disk-cleanup',
  'server-ssh-key-rotation',
  'vm-snapshot',
  'db-migration',
  'service-task',
  'apex-git-sync',
  'apex-update',
  'apex-workspace',
  'apex-logs-collect',
  'apex-backup-drill',
  'app-rollback',
  'app-preview',
  'rotate-all-secrets',
]);

function getQueue(name: string): Queue {
  return SLOW_JOB_TYPES.has(name) ? slowQueue : fastQueue;
}

async function totalCount(fn: (q: Queue) => Promise<number>): Promise<number> {
  const [fast, slow] = await Promise.all([fn(fastQueue), fn(slowQueue)]);
  return fast + slow;
}

async function mergeArrays<T>(fn: (q: Queue) => Promise<T[]>): Promise<T[]> {
  const [fast, slow] = await Promise.all([fn(fastQueue), fn(slowQueue)]);
  return [...fast, ...slow];
}

/**
 * Jobs whose handlers are NOT idempotent — a retried run can duplicate
 * real-world effects (second backup, second snapshot, double terraform
 * apply). Retrying them is worse than failing fast; operators re-run the
 * job explicitly after fixing the cause.
 */
const NON_IDEMPOTENT_JOBS = new Set([
  'backup-create',
  'backup-restore',
  'backup-replication',
  'backup-restore-drill',
  'deploy-service',
  'destroy-service',
  'vm-snapshot',
  'db-migration',
  'rotate-all-secrets',
  'apex-update',
  'apex-workspace',
  'apex-git-sync',
]);

/**
 * Unified queue interface that routes jobs to a fast or slow BullMQ queue
 * based on job type. Fast jobs (scans, health checks, notifications) get
 * high concurrency and a short lock; slow jobs (deploy, backup) get low
 * concurrency and a long lock so they don't starve quick work.
 */
export const jobQueue = {
  add: async (name: string, data?: Record<string, unknown>, opts?: any) => {
    const ctx = reqContext.getStore();
    const dataWithCorrelation = { ...(data || {}), correlationId: ctx?.reqId };
    // Non-idempotent jobs must not be silently retried (a retry would
    // duplicate backups/snapshots/applies). Explicit caller opts win.
    const effectiveOpts =
      NON_IDEMPOTENT_JOBS.has(name) && (!opts || opts.attempts === undefined)
        ? { ...opts, attempts: 1 }
        : opts;
    return getQueue(name).add(name, dataWithCorrelation, effectiveOpts);
  },

  getWaitingCount: () => totalCount((q) => q.getWaitingCount()),
  getActiveCount: () => totalCount((q) => q.getActiveCount()),
  getFailedCount: () => totalCount((q) => q.getFailedCount()),
  getDelayedCount: () => totalCount((q) => q.getDelayedCount()),
  getCompletedCount: () => totalCount((q) => q.getCompletedCount()),
  getRepeatableJobs: () => mergeArrays((q) => q.getRepeatableJobs()),

  removeRepeatable: async (name: string, opts: any, jobId?: string) => {
    await Promise.all([
      fastQueue.removeRepeatable(name, opts, jobId),
      slowQueue.removeRepeatable(name, opts, jobId),
    ]);
  },

  removeRepeatableByKey: async (key: string) => {
    await Promise.all([fastQueue.removeRepeatableByKey(key), slowQueue.removeRepeatableByKey(key)]);
  },

  getJob: async (id: string) => {
    return (await fastQueue.getJob(id)) || (await slowQueue.getJob(id));
  },
};
