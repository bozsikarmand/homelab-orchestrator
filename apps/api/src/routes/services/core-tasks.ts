import { Router } from 'express';
import { z } from 'zod';
import { serviceTaskRepository } from '../../repositories/serviceTask.js';
import { requireServiceAccess } from '../../middleware/rbac.js';
import { AppError } from '../../middleware/error.js';
import { auditRequest } from '../../services/audit.js';
import { jobQueue } from '../../lib/queue.js';

const CRON_PATTERN = /^(\S+\s+){4}\S+$/;

const taskSchema = z.object({
  name: z.string().min(1).max(200),
  command: z.string().min(1).max(2000),
  cronExpression: z.string().regex(CRON_PATTERN, 'Invalid cron expression (5 fields expected)'),
  enabled: z.boolean().optional().default(true),
});

const taskUpdateSchema = taskSchema.partial();

export const coreTasksRouter: Router = Router({ mergeParams: true });

// GET /:id/tasks
coreTasksRouter.get('/', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const tasks = await serviceTaskRepository.findMany({
      where: { serviceId: (req.params as Record<string, string>).id },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ tasks });
  } catch (err) {
    next(err);
  }
});

// POST /:id/tasks
coreTasksRouter.post('/', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const data = taskSchema.parse(req.body);

    const task = await serviceTaskRepository.create({
      data: { serviceId, ...data },
    });

    if (task.enabled) {
      const { registerServiceTask } = await import('../../jobs/service-task-registry.js');
      await registerServiceTask(task);
    }

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { operation: 'service_task_create', taskName: task.name, cron: task.cronExpression },
    });

    res.status(201).json({ task });
  } catch (err) {
    next(err);
  }
});

// PATCH /:id/tasks/:taskId
coreTasksRouter.patch('/:taskId', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;
    const data = taskUpdateSchema.parse(req.body);

    const existing = await serviceTaskRepository.findUnique({ where: { id: params.taskId } });
    if (!existing || existing.serviceId !== params.id) {
      throw new AppError(404, 'Task not found', 'NOT_FOUND');
    }

    const task = await serviceTaskRepository.update({
      where: { id: existing.id },
      data,
    });

    const { registerServiceTask, unregisterServiceTask } = await import(
      '../../jobs/service-task-registry.js'
    );
    await unregisterServiceTask(existing);
    if (task.enabled) {
      await registerServiceTask(task);
    }

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: params.id,
      details: { operation: 'service_task_update', taskName: task.name },
    });

    res.json({ task });
  } catch (err) {
    next(err);
  }
});

// DELETE /:id/tasks/:taskId
coreTasksRouter.delete('/:taskId', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;

    const existing = await serviceTaskRepository.findUnique({ where: { id: params.taskId } });
    if (!existing || existing.serviceId !== params.id) {
      throw new AppError(404, 'Task not found', 'NOT_FOUND');
    }

    const { unregisterServiceTask } = await import('../../jobs/service-task-registry.js');
    await unregisterServiceTask(existing);
    await serviceTaskRepository.delete({ where: { id: existing.id } });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: params.id,
      details: { operation: 'service_task_delete', taskName: existing.name },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// POST /:id/tasks/:taskId/run — trigger an immediate run
coreTasksRouter.post('/:taskId/run', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;

    const existing = await serviceTaskRepository.findUnique({ where: { id: params.taskId } });
    if (!existing || existing.serviceId !== params.id) {
      throw new AppError(404, 'Task not found', 'NOT_FOUND');
    }

    await jobQueue.add('service-task', { taskId: existing.id, serviceId: existing.serviceId });

    res.status(202).json({ queued: true });
  } catch (err) {
    next(err);
  }
});
