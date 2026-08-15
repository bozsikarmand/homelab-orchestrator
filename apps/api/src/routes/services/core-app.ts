import { Router } from 'express';
import { serviceRepository } from '../../repositories/service.js';
import { jobRepository } from '../../repositories/job.js';
import { requireServiceAccess } from '../../middleware/rbac.js';
import { AppError } from '../../middleware/error.js';
import { auditRequest } from '../../services/audit.js';
import { jobQueue } from '../../lib/queue.js';
import crypto from 'crypto';

export const coreAppRouter: Router = Router({ mergeParams: true });

// POST /:id/app/redeploy — pull latest commit and redeploy
coreAppRouter.post('/redeploy', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.catalogSlug !== 'app') throw new AppError(400, 'Not a git app', 'INVALID_SERVICE');

    const job = await jobRepository.create({
      data: {
        type: 'DEPLOY_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: { redeploy: true } as any,
      },
    });

    await jobQueue.add(
      'deploy-service',
      {
        jobId: job.id,
        serviceId: service.id,
        serverId: service.serverId,
        catalogSlug: 'app',
        config: service.config,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'SERVICE_DEPLOYED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'app_redeploy' },
    });

    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});

// POST /:id/app/rollback — roll back to the previous deployment
coreAppRouter.post('/rollback', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.catalogSlug !== 'app') throw new AppError(400, 'Not a git app', 'INVALID_SERVICE');

    const job = await jobRepository.create({
      data: {
        type: 'DEPLOY_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: { rollback: true } as any,
      },
    });

    await jobQueue.add(
      'app-rollback',
      {
        jobId: job.id,
        serviceId: service.id,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'app_rollback' },
    });

    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});

// GET /:id/app/webhook — show (or lazily create) the auto-deploy webhook
coreAppRouter.get('/webhook', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.catalogSlug !== 'app') throw new AppError(400, 'Not a git app', 'INVALID_SERVICE');

    const config = (service.config ?? {}) as Record<string, unknown>;
    let secret = config.webhook_secret as string | undefined;

    if (!secret) {
      secret = crypto.randomBytes(24).toString('hex');
      await serviceRepository.update({
        where: { id: service.id },
        data: { config: { ...config, webhook_secret: secret } as any },
      });
    }

    res.json({ path: `/api/webhooks/git/${service.id}?token=${secret}` });
  } catch (err) {
    next(err);
  }
});

// POST /:id/app/webhook/regenerate — rotate the webhook secret
coreAppRouter.post('/webhook/regenerate', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.catalogSlug !== 'app')
      throw new AppError(400, 'Not a git app', 'INVALID_SERVICE');

    const config = (service.config ?? {}) as Record<string, unknown>;
    const secret = crypto.randomBytes(24).toString('hex');
    await serviceRepository.update({
      where: { id: service.id },
      data: { config: { ...config, webhook_secret: secret } as any },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'app_webhook_regenerate' },
    });

    res.json({ path: `/api/webhooks/git/${service.id}?token=${secret}` });
  } catch (err) {
    next(err);
  }
});
