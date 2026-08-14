import { drRunbookExecutionRepository } from '../repositories/drRunbookExecution.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';

export const drRouter: Router = Router();

drRouter.use(authenticate);

drRouter.get('/executions/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const executions = await drRunbookExecutionRepository.findMany({
      where: { orgId },
      orderBy: { startedAt: 'desc' },
      take: 20,
    });
    res.json({ executions });
  } catch (err) {
    next(err);
  }
});

drRouter.post('/executions/:orgId', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const body = z
      .object({
        name: z.string().min(1),
        steps: z
          .array(z.object({ name: z.string(), status: z.string().default('PENDING') }))
          .default([]),
      })
      .parse(req.body);

    const execution = await drRunbookExecutionRepository.create({
      data: {
        orgId,
        name: body.name,
        status: 'PENDING',
        steps: body.steps,
        triggeredById: req.user!.userId,
      },
    });

    res.status(201).json({ execution });
  } catch (err) {
    next(err);
  }
});

drRouter.patch('/executions/:orgId/:id', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const id = (req.params as Record<string, string>).id;
    const body = z
      .object({
        status: z.enum(['PENDING', 'RUNNING', 'COMPLETED', 'FAILED']).optional(),
        steps: z.array(z.any()).optional(),
        summary: z.string().optional(),
        error: z.string().optional().nullable(),
      })
      .parse(req.body);

    const data: Record<string, unknown> = { ...body };
    if (body.status === 'COMPLETED' || body.status === 'FAILED') {
      data.completedAt = new Date();
    }

    const execution = await drRunbookExecutionRepository.update({ where: { id }, data });
    res.json({ execution });
  } catch (err) {
    next(err);
  }
});
