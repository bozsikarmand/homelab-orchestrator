import { jobRepository } from '../repositories/job.js';
import { jobLogRepository } from '../repositories/jobLog.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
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
        select: {
          id: true,
          orgId: true,
          type: true,
          status: true,
          progress: true,
          serverId: true,
          serviceId: true,
          createdAt: true,
          completedAt: true,
          startedAt: true,
          error: true,
        },
        orderBy: { createdAt: 'desc' },
        take,
        skip,
      }),
      jobRepository.count({ where }),
    ]);

    const serverIds = [...new Set(jobs.map((j) => j.serverId).filter(Boolean))] as string[];
    const serviceIds = [...new Set(jobs.map((j) => j.serviceId).filter(Boolean))] as string[];

    const [servers, services] = await Promise.all([
      serverIds.length > 0
        ? serverRepository.findMany({
            where: { id: { in: serverIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      serviceIds.length > 0
        ? serviceRepository.findMany({
            where: { id: { in: serviceIds } },
            select: { id: true, name: true, catalogSlug: true },
          })
        : Promise.resolve([]),
    ]);

    const serverById = new Map(servers.map((s) => [s.id, s]));
    const serviceById = new Map(services.map((s) => [s.id, s]));

    const jobsWithRelations = jobs.map((job) => ({
      ...job,
      server: job.serverId ? (serverById.get(job.serverId) ?? null) : null,
      service: job.serviceId ? (serviceById.get(job.serviceId) ?? null) : null,
    }));

    res.json({ jobs: jobsWithRelations, pagination: { limit, offset, total } });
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

    // Cap the replay window: unbounded log history was returned whole, and
    // long-running jobs (deploys, imports) can accumulate tens of thousands
    // of lines. `after` (log id) enables paging deeper if ever needed.
    const after = req.query.after ? String(req.query.after) : undefined;
    const logs = await jobLogRepository.findMany({
      where: { jobId: job.id, ...(after ? { id: { gt: after } } : {}) },
      orderBy: { createdAt: 'asc' },
      take: 1000,
      select: { id: true, level: true, message: true, createdAt: true },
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
    // BullMQ job names are kebab-case ('harden-server'); the DB stores the
    // enum form ('HARDEN_SERVER'). Enqueueing with the raw enum makes the
    // processor throw "Unknown job type" before it ever updates the new DB
    // row, which is then stuck in PENDING forever.
    const queueName = job.type.toLowerCase().replace(/_/g, '-');
    await jobQueue.add(queueName, payload);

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
