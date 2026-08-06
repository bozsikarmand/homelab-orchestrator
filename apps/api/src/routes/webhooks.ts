import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { jobQueue } from '../lib/queue.js';

export const webhooksRouter: Router = Router();

/**
 * Git push webhook for auto-deploy of "app" services.
 *
 * Public endpoint secured by a per-app shared secret (generated from the app
 * panel, stored in service.config.webhook_secret). Works with GitHub push
 * events, GitLab push hooks, and any other git host that can POST to a URL.
 *
 * POST /api/webhooks/git/:serviceId?token=<secret>
 */
webhooksRouter.post('/git/:serviceId', async (req, res, next) => {
  try {
    const serviceId = req.params.serviceId as string;
    const token = (req.query.token as string) || (req.headers['x-webhook-token'] as string);

    if (!token) {
      res.status(401).json({ error: 'Missing webhook token' });
      return;
    }

    const service = await prisma.service.findUnique({ where: { id: serviceId } });
    if (!service || service.catalogSlug !== 'app') {
      res.status(404).json({ error: 'App not found' });
      return;
    }

    const config = (service.config ?? {}) as Record<string, unknown>;
    const expected = config.webhook_secret as string | undefined;
    if (!expected || token !== expected) {
      res.status(403).json({ error: 'Invalid webhook token' });
      return;
    }

    if (service.status !== 'RUNNING') {
      res.status(409).json({ error: `App is ${service.status}, cannot redeploy` });
      return;
    }

    // Only redeploy on push events targeting the configured branch.
    // (GitHub: X-GitHub-Event: push + payload.ref; GitLab: X-Gitlab-Event:
    // Push Hook + payload.ref. Unknown/missing headers → accept.)
    const ghEvent = req.headers['x-github-event'] as string | undefined;
    const glEvent = req.headers['x-gitlab-event'] as string | undefined;
    if (ghEvent && ghEvent !== 'push') {
      res.json({ queued: false, reason: `ignored event: ${ghEvent}` });
      return;
    }
    if (glEvent && !/push/i.test(glEvent)) {
      res.json({ queued: false, reason: `ignored event: ${glEvent}` });
      return;
    }

    const ref = (req.body as any)?.ref as string | undefined;
    const branch = (config.git_branch as string) || 'main';
    if (ref && ref !== `refs/heads/${branch}`) {
      res.json({ queued: false, reason: `ignored ref: ${ref} (watching ${branch})` });
      return;
    }

    const job = await prisma.job.create({
      data: {
        type: 'DEPLOY_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        payload: { redeploy: true, trigger: 'webhook' } as any,
      },
    });

    await jobQueue.add('deploy-service', {
      jobId: job.id,
      serviceId: service.id,
      serverId: service.serverId,
      catalogSlug: 'app',
      config: service.config,
    }, { attempts: 1 });

    res.status(202).json({ queued: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});
