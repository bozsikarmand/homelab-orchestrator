import { jobRepository } from '../repositories/job.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { organizationRepository } from '../repositories/organization.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { requirePlatformAdmin } from '../middleware/rbac.js';
import { AppError } from '../middleware/error.js';
import { auditRequest } from '../services/audit.js';
import { jobQueue } from '../lib/queue.js';
import { buildRotationPlan, type RotationStepId } from '../services/unified-rotation.js';

export const unifiedSecretsRouter: Router = Router();

unifiedSecretsRouter.use(authenticate);

/**
 * List all unified secret rotation targets: platform secrets, external APIs,
 * OpenBao root and playit.gg KV secret.
 */
unifiedSecretsRouter.get('/', requirePlatformAdmin, async (_req, res, next) => {
  try {
    const plan = await buildRotationPlan();
    res.json({ targets: plan.steps, restartRequired: plan.restartRequired });
  } catch (err) {
    next(err);
  }
});

const rotateAllSchema = z.object({
  steps: z.array(z.string()).optional(),
  manualValues: z.record(z.string(), z.string()).default({}),
});

/**
 * Start the unified "Rotate all" job.
 */
unifiedSecretsRouter.post('/rotate-all', requirePlatformAdmin, async (req, res, next) => {
  try {
    const body = rotateAllSchema.parse(req.body);
    const plan = await buildRotationPlan();

    const requestedSteps = body.steps?.length
      ? body.steps.filter((id): id is RotationStepId =>
          plan.steps.some((s) => s.id === id),
        )
      : plan.steps.map((s) => s.id);

    if (requestedSteps.length === 0) {
      throw new AppError(400, 'No rotatable steps selected', 'INVALID_INPUT');
    }

    // Validate required manual values.
    for (const step of plan.steps) {
      if (!requestedSteps.includes(step.id)) continue;
      if (step.manualInputRequired && !body.manualValues[step.id]) {
        throw new AppError(
          400,
          `Manual value required for ${step.name}`,
          'INVALID_INPUT',
        );
      }
    }

    const orgId = req.user!.orgId
      || (await orgMemberRepository.findFirst({
        where: { userId: req.user!.userId },
        select: { orgId: true },
      }))?.orgId
      || (await organizationRepository.findFirst({
        select: { id: true },
      }))?.id
      || '';
    if (!orgId) {
      throw new AppError(400, 'No organization context found for user', 'INVALID_INPUT');
    }

    const job = await jobRepository.create({
      data: {
        type: 'ROTATE_ALL_SECRETS',
        orgId,
        triggeredById: req.user!.userId,
        payload: {
          steps: requestedSteps,
          manualValues: body.manualValues,
        },
      },
    });

    await jobQueue.add('rotate-all-secrets', {
      jobId: job.id,
      steps: requestedSteps,
      manualValues: body.manualValues,
    });

    await auditRequest(req, {
      action: 'CREDENTIALS_ROTATED',
      resource: 'unified_secrets',
      details: { steps: requestedSteps },
    });

    res.json({ jobId: job.id });
  } catch (err) {
    next(err);
  }
});
