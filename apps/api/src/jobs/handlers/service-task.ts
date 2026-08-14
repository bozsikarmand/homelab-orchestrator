import { jobRepository } from '../../repositories/job.js';
import { serviceTaskRepository } from '../../repositories/serviceTask.js';
import { Job } from 'bullmq';
import { JobLogger } from '../log.js';
import { sshExecOnService } from '../../services/service-logs.js';

/**
 * Run a scheduled per-service task (cron-triggered SSH command on the
 * service VM). Registered as a BullMQ repeatable job per enabled task.
 *
 * Materializes a real Job row per run so output lands in the job logs UI
 * (same pattern as scheduled backups in processor.ts).
 */
export async function handleServiceTask(job: Job): Promise<void> {
  const { taskId } = job.data;

  const task = await serviceTaskRepository.findUnique({
    where: { id: taskId },
    include: { service: true },
  });
  if (!task || !task.enabled) return;

  const jobRow = await jobRepository.create({
    data: {
      type: 'SERVICE_TASK',
      orgId: task.service.orgId,
      serviceId: task.serviceId,
      serverId: task.service.serverId,
      status: 'RUNNING',
      startedAt: new Date(),
      payload: { taskId: task.id, taskName: task.name, command: task.command },
    },
  });

  const logger = new JobLogger(jobRow.id);
  await logger.info(`Running scheduled task "${task.name}": ${task.command}`);

  try {
    const result = await sshExecOnService(task.serviceId, task.command, { timeout: 300000 });
    const out = result.stdout.trim();
    if (out) await logger.info(out.slice(0, 4000));
    const errOut = result.stderr.trim();
    if (errOut) await logger.warn(errOut.slice(0, 2000));

    await serviceTaskRepository.update({
      where: { id: task.id },
      data: { lastRunAt: new Date(), lastStatus: 'SUCCESS' },
    });
    await jobRepository.update({
      where: { id: jobRow.id },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
    await logger.info(`Task "${task.name}" completed`);
  } catch (err: any) {
    await logger.error(`Task "${task.name}" failed: ${err.message}`);
    await serviceTaskRepository.update({
      where: { id: task.id },
      data: { lastRunAt: new Date(), lastStatus: 'FAILED' },
    });
    await jobRepository.update({
      where: { id: jobRow.id },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
    throw err;
  }
}
