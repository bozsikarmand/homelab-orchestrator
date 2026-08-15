import { jobRepository } from '../repositories/job.js';
import { jobLogRepository } from '../repositories/jobLog.js';
import { Router } from 'express';
import { jobQueue } from '../lib/queue.js';
import { parsePagination } from '../lib/pagination.js';
import { authenticate, requireResourceScope } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { AppError } from '../middleware/error.js';
import { auditRequest } from '../services/audit.js';

export const jobsRouter: Router = Router();

jobsRouter.use(authenticate);
jobsRouter.use(requireResourceScope('jobs'));

// List jobs
jobsRouter.get('/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const { status, type, serverId, serviceId } = req.query;
    const { limit, offset, take, skip } = parsePagination(
      req.query as { limit?: string; offset?: string }
    );
    const orgId = (req.params as Record<string, string>).orgId;

    const where = {
      orgId,
      ...(status && { status: status as any }),
      ...(type && { type: type as any }),
      ...(serverId && { serverId: serverId as string }),
      ...(serviceId && { serviceId: serviceId as string }),
    };

    const [jobs, total] = await Promise.all([
      jobRepository.findMany({
        where,
        include: {
          server: { select: { id: true, name: true } },
          service: { select: { id: true, name: true, catalogSlug: true } },
        },
        orderBy: { createdAt: 'desc' },
        take,
        skip,
      }),
      jobRepository.count({ where }),
    ]);

    res.json({ jobs, pagination: { limit, offset, total } });
  } catch (err) {
    next(err);
  }
});

// Get single job
jobsRouter.get('/:orgId/:id', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;
    const orgId = params.orgId;
    const job = await jobRepository.findUnique({
      where: { id: params.id },
      include: {
        server: true,
        service: true,
      },
    });

    if (!job || job.orgId !== orgId) {
      throw new AppError(404, 'Job not found', 'NOT_FOUND');
    }

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Get job logs
jobsRouter.get('/:orgId/:id/logs', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;
    const orgId = params.orgId;
    const job = await jobRepository.findUnique({
      where: { id: params.id },
      select: { id: true, orgId: true },
    });

    if (!job || job.orgId !== orgId) {
      throw new AppError(404, 'Job not found', 'NOT_FOUND');
    }

    const logs = await jobLogRepository.findMany({
      where: { jobId: job.id },
      orderBy: { createdAt: 'asc' },
      select: { level: true, message: true, createdAt: true },
    });

    res.json({ logs });
  } catch (err) {
    next(err);
  }
});

// Cancel job
jobsRouter.post('/:orgId/:id/cancel', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;
    const orgId = params.orgId;
    const job = await jobRepository.findUnique({
      where: { id: params.id },
    });

    if (!job || job.orgId !== orgId) {
      throw new AppError(404, 'Job not found', 'NOT_FOUND');
    }

    if (job.status !== 'PENDING' && job.status !== 'RUNNING') {
      throw new AppError(400, 'Job cannot be cancelled', 'INVALID_STATUS');
    }

    await jobRepository.update({
      where: { id: job.id },
      data: {
        status: 'CANCELLED',
        completedAt: new Date(),
      },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Retry a completed/failed job
jobsRouter.post('/:orgId/:id/retry', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;
    const orgId = params.orgId;
    const job = await jobRepository.findUnique({
      where: { id: params.id },
      include: { server: true, service: true },
    });

    if (!job || job.orgId !== orgId) {
      throw new AppError(404, 'Job not found', 'NOT_FOUND');
    }

    const retryableStatuses = ['COMPLETED', 'FAILED', 'CANCELLED'];
    if (!retryableStatuses.includes(job.status)) {
      throw new AppError(
        400,
        'Job can only be retried when completed, failed or cancelled',
        'INVALID_STATUS'
      );
    }

    const newJob = await jobRepository.create({
      data: {
        orgId: job.orgId,
        type: job.type,
        serverId: job.serverId,
        serviceId: job.serviceId,
        triggeredById: req.user!.userId,
        payload: job.payload ?? {},
      },
    });

    const payload = { ...((job.payload as Record<string, unknown>) || {}), jobId: newJob.id };
    await jobQueue.add(job.type, payload);

    await auditRequest(req, {
      action: 'JOB_CREATED',
      resource: 'job',
      resourceId: newJob.id,
      details: { retriedFrom: job.id, type: job.type },
    });

    res.json({ success: true, jobId: newJob.id });
  } catch (err) {
    next(err);
  }
});
