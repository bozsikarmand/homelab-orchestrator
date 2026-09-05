import { jobRepository } from '../repositories/job.js';
import { serviceRepository } from '../repositories/service.js';
import { Router } from 'express';
import { timingSafeEqual } from 'crypto';
import { jobQueue } from '../lib/queue.js';
import { logger } from '../lib/logger.js';

export const webhooksRouter: Router = Router();

/**
 * Git webhook for auto-deploy + PR previews of "app" services.
 *
 * Public endpoint secured by a per-app shared secret (generated from the app
 * panel, stored in service.config.webhook_secret).
 *
 * - Push to the configured branch → redeploy (GitHub push / GitLab Push Hook)
 * - PR opened/updated → preview deploy at pr-<N>-app-<id8>.<domain>
 *   (GitHub pull_request / GitLab Merge Request Hook)
 * - PR closed/merged → preview cleanup
 *
 * POST /api/webhooks/git/:serviceId
 * Auth: Authorization: Bearer <secret>  (preferred — secrets in URLs leak
 * into proxy and access logs; ?token=<secret> is still accepted for
 * backward compatibility but deprecated).
 */

interface PrEvent {
  pr: string;
  refspec: string;
  sha: string;
  action: 'deploy' | 'cleanup';
}

function detectGitProvider(req: {
  headers: Record<string, unknown>;
  body: any;
}): 'github' | 'gitlab' | null {
  const ghEvent = req.headers['x-github-event'] as string | undefined;
  const glEvent = req.headers['x-gitlab-event'] as string | undefined;
  if (ghEvent) return 'github';
  if (glEvent) return 'gitlab';
  // Fallback to body shape
  if (req.body?.pull_request?.number) return 'github';
  if (req.body?.object_attributes?.iid) return 'gitlab';
  return null;
}

function extractPrEvent(req: { headers: Record<string, unknown>; body: any }): PrEvent | null {
  const ghEvent = req.headers['x-github-event'] as string | undefined;
  const glEvent = req.headers['x-gitlab-event'] as string | undefined;
  const body = req.body;

  if (ghEvent === 'pull_request') {
    const action = body?.action as string | undefined;
    const pr = body?.pull_request?.number;
    const sha = body?.pull_request?.head?.sha;
    if (!pr || !sha) return null;
    if (action === 'opened' || action === 'reopened' || action === 'synchronize') {
      return { pr: String(pr), refspec: `pull/${pr}/head`, sha, action: 'deploy' };
    }
    if (action === 'closed') {
      return { pr: String(pr), refspec: `pull/${pr}/head`, sha, action: 'cleanup' };
    }
    return null;
  }

  if (glEvent === 'Merge Request Hook') {
    const attrs = body?.object_attributes;
    const pr = attrs?.iid;
    const sha = attrs?.last_commit?.id;
    const glAction = (attrs?.action as string | undefined) || (attrs?.state as string | undefined);
    if (!pr || !sha) return null;
    if (
      glAction === 'open' ||
      glAction === 'reopen' ||
      glAction === 'update' ||
      glAction === 'opened'
    ) {
      return { pr: String(pr), refspec: `merge-requests/${pr}/head`, sha, action: 'deploy' };
    }
    if (
      glAction === 'close' ||
      glAction === 'closed' ||
      glAction === 'merge' ||
      glAction === 'merged'
    ) {
      return { pr: String(pr), refspec: `merge-requests/${pr}/head`, sha, action: 'cleanup' };
    }
    return null;
  }

  return null;
}
webhooksRouter.post('/git/:serviceId', async (req, res, next) => {
  try {
    const serviceId = req.params.serviceId as string;
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    // Header first (no log leakage); query param kept for existing hooks.
    const token =
      bearer || (req.headers['x-webhook-token'] as string) || (req.query.token as string);
    if (req.query.token && bearer) {
      logger.warn(
        'Webhook authenticated via Bearer header; ?token= in URL is deprecated (leaks into logs)'
      );
    }

    if (!token) {
      res.status(401).json({ error: 'Missing webhook token' });
      return;
    }

    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service || service.catalogSlug !== 'app') {
      res.status(404).json({ error: 'App not found' });
      return;
    }

    const config = (service.config ?? {}) as Record<string, unknown>;
    const expected = config.webhook_secret as string | undefined;
    if (!expected || token.length !== expected.length) {
      res.status(403).json({ error: 'Invalid webhook token' });
      return;
    }
    if (!timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
      res.status(403).json({ error: 'Invalid webhook token' });
      return;
    }

    if (service.status !== 'RUNNING') {
      res.status(409).json({ error: `App is ${service.status}, cannot redeploy` });
      return;
    }

    const ghEvent = req.headers['x-github-event'] as string | undefined;
    const glEvent = req.headers['x-gitlab-event'] as string | undefined;

    // --- PR preview events (deploy or clean up a preview environment) ---
    const prEvent = extractPrEvent(req);
    const gitProvider = detectGitProvider(req);
    if (prEvent) {
      const job = await jobRepository.create({
        data: {
          type: 'DEPLOY_SERVICE',
          orgId: service.orgId,
          serviceId: service.id,
          serverId: service.serverId,
          payload: {
            preview: true,
            pr: prEvent.pr,
            action: prEvent.action,
            provider: gitProvider,
          } as any,
        },
      });

      await jobQueue.add(
        'app-preview',
        {
          jobId: job.id,
          serviceId: service.id,
          pr: prEvent.pr,
          refspec: prEvent.refspec,
          sha: prEvent.sha,
          action: prEvent.action,
          provider: gitProvider,
        },
        { attempts: 1 }
      );

      res.status(202).json({ queued: true, preview: prEvent.pr, action: prEvent.action });
      return;
    }

    // --- Push events (redeploy the configured branch) ---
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

    const job = await jobRepository.create({
      data: {
        type: 'DEPLOY_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        payload: { redeploy: true, trigger: 'webhook' } as any,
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

    res.status(202).json({ queued: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});
