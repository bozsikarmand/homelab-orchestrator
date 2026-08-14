import { jobQueue } from '../lib/queue.js';
import type { ServiceTask } from '../generated/prisma/client.js';

/**
 * Register/unregister per-service scheduled tasks as BullMQ repeatable jobs.
 * Re-adding with the same jobId updates the repeat pattern in place.
 */
export async function registerServiceTask(task: ServiceTask): Promise<void> {
  await jobQueue.add(
    'service-task',
    { taskId: task.id, serviceId: task.serviceId },
    {
      repeat: { pattern: task.cronExpression },
      jobId: `service-task-${task.id}`,
    }
  );
}

export async function unregisterServiceTask(task: {
  id: string;
  cronExpression: string;
}): Promise<void> {
  await jobQueue.removeRepeatable(
    'service-task',
    { pattern: task.cronExpression },
    `service-task-${task.id}`
  );
}
