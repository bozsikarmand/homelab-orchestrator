import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { AppError } from '../middleware/error.js';

export const jobsRouter: Router = Router();

jobsRouter.use(authenticate);
jobsRouter.use(requireOrg('VIEWER'));

// List jobs
jobsRouter.get('/', async (req, res, next) => {
  try {
    const { status, type, serverId, serviceId, limit = '50' } = req.query;

    const jobs = await prisma.job.findMany({
      where: {
        orgId: req.user!.orgId,
        ...(status && { status: status as any }),
        ...(type && { type: type as any }),
        ...(serverId && { serverId: serverId as string }),
        ...(serviceId && { serviceId: serviceId as string }),
      },
      include: {
        server: { select: { id: true, name: true } },
        service: { select: { id: true, name: true, catalogSlug: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: parseInt(limit as string, 10),
    });

    res.json({ jobs });
  } catch (err) {
    next(err);
  }
});

// Get single job
jobsRouter.get('/:id', async (req, res, next) => {
  try {
    const job = await prisma.job.findUnique({
      where: { id: req.params.id },
      include: {
        server: true,
        service: true,
      },
    });

    if (!job || job.orgId !== req.user!.orgId) {
      throw new AppError(404, 'Job not found', 'NOT_FOUND');
    }

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Get job logs
jobsRouter.get('/:id/logs', async (req, res, next) => {
  try {
    const job = await prisma.job.findUnique({
      where: { id: req.params.id },
      select: { id: true, orgId: true },
    });

    if (!job || job.orgId !== req.user!.orgId) {
      throw new AppError(404, 'Job not found', 'NOT_FOUND');
    }

    const logs = await prisma.jobLog.findMany({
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
jobsRouter.post('/:id/cancel', async (req, res, next) => {
  try {
    const job = await prisma.job.findUnique({
      where: { id: req.params.id },
    });

    if (!job || job.orgId !== req.user!.orgId) {
      throw new AppError(404, 'Job not found', 'NOT_FOUND');
    }

    if (job.status !== 'PENDING' && job.status !== 'RUNNING') {
      throw new AppError(400, 'Job cannot be cancelled', 'INVALID_STATUS');
    }

    await prisma.job.update({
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
