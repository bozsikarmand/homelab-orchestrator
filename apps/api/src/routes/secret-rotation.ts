import { jobRepository } from '../repositories/job.js';
import { serviceRepository } from '../repositories/service.js';
import { Router } from 'express';
import { z } from 'zod';
import { jobQueue } from '../lib/queue.js';
import { authenticate } from '../middleware/auth.js';
import { requirePlatformAdmin } from '../middleware/rbac.js';
import { AppError } from '../middleware/error.js';
import { auditRequest } from '../services/audit.js';

export const secretRotationRouter: Router = Router();

secretRotationRouter.use(authenticate);

const rotateGlobalSchema = z.object({
  target: z.enum(['openbao-root', 'playit-global', 'all']),
  newValue: z.string().optional(),
});

/**
 * List rotatable global secrets and the services that would be affected.
 */
secretRotationRouter.get(
  '/settings/secrets/rotation-targets',
  requirePlatformAdmin,
  async (req, res, next) => {
    try {
      const minecraftServices = await serviceRepository.findMany({
        where: {
          status: 'RUNNING',
          OR: [
            { catalogSlug: 'game-server' },
            { catalogSlug: 'imported-vm', config: { path: ['service_type'], equals: 'minecraft' } },
          ],
        },
        select: { id: true, name: true, catalogSlug: true, ipAddress: true },
      });

      res.json({
        targets: [
          {
            id: 'openbao-root',
            name: 'OpenBao root token',
            type: 'openbao-root',
            affectedServices: [],
          },
          {
            id: 'playit-global',
            name: 'playit.gg Minecraft secret',
            type: 'kv-secret',
            kvPath: 'playit/minecraft',
            kvKey: 'secret_key',
            affectedServices: minecraftServices.map((s) => ({
              id: s.id,
              name: s.name,
              ipAddress: s.ipAddress,
            })),
          },
        ],
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Rotate a global secret.  Creates one or more ROTATE_CREDENTIALS jobs.
 */
secretRotationRouter.post(
  '/settings/secrets/rotate',
  requirePlatformAdmin,
  async (req, res, next) => {
    try {
      const body = rotateGlobalSchema.parse(req.body);
      const jobs: Array<{ id: string; type: string }> = [];

      if (body.target === 'openbao-root' || body.target === 'all') {
        const job = await jobRepository.create({
          data: {
            type: 'ROTATE_CREDENTIALS',
            orgId: req.user!.orgId ?? '',
            triggeredById: req.user!.userId,
            payload: { rotationType: 'openbao-root' },
          },
        });
        await jobQueue.add('rotate-credentials', { jobId: job.id, rotationType: 'openbao-root' });
        jobs.push({ id: job.id, type: 'openbao-root' });
      }

      if (body.target === 'playit-global' || body.target === 'all') {
        if (!body.newValue) {
          throw new AppError(400, 'playit-global rotation requires newValue', 'INVALID_INPUT');
        }

        const minecraftServices = await serviceRepository.findMany({
          where: {
            status: 'RUNNING',
            OR: [
              { catalogSlug: 'game-server' },
              {
                catalogSlug: 'imported-vm',
                config: { path: ['service_type'], equals: 'minecraft' },
              },
            ],
          },
          include: { server: { include: { provider: true } } },
        });

        const vmTargets = minecraftServices
          .filter((s) => s.ipAddress)
          .map((s) => {
            const providerCreds = s.server.provider.credentials as Record<string, unknown> | null;
            return {
              ipAddress: s.ipAddress!,
              refreshScript: '/home/deploy/.local/bin/update-playit-env.sh',
              serviceName: 'playit',
              jumpHost: providerCreds?.sshJumpHost ? String(providerCreds.sshJumpHost) : undefined,
            };
          });

        const job = await jobRepository.create({
          data: {
            type: 'ROTATE_CREDENTIALS',
            orgId: req.user!.orgId ?? '',
            triggeredById: req.user!.userId,
            payload: {
              rotationType: 'kv-secret',
              path: 'playit/minecraft',
              key: 'secret_key',
              newValue: body.newValue,
              vmTargets,
            },
          },
        });

        await jobQueue.add('rotate-credentials', {
          jobId: job.id,
          rotationType: 'kv-secret',
          path: 'playit/minecraft',
          key: 'secret_key',
          newValue: body.newValue,
          vmTargets,
        });

        jobs.push({ id: job.id, type: 'playit-global' });
      }

      await auditRequest(req, {
        action: 'CREDENTIALS_ROTATED',
        resource: 'settings',
        details: { target: body.target, jobCount: jobs.length },
      });

      res.json({ jobs });
    } catch (err) {
      next(err);
    }
  }
);
