import { webhookSubscriptionRepository } from '../repositories/webhookSubscription.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';

export const webhookSubscriptionsRouter: Router = Router();

const EVENT_TYPES = [
  'service.deployed',
  'service.destroyed',
  'backup.completed',
  'backup.failed',
  'alert.created',
  'alert.acknowledged',
  'server.connected',
  'server.disconnected',
  'job.completed',
  'job.failed',
] as const;

webhookSubscriptionsRouter.use(authenticate);

webhookSubscriptionsRouter.get('/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const subscriptions = await webhookSubscriptionRepository.findMany({
      where: { orgId },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ subscriptions });
  } catch (err) {
    next(err);
  }
});

webhookSubscriptionsRouter.post('/:orgId', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const body = z
      .object({
        url: z.string().url(),
        events: z.array(z.enum(EVENT_TYPES)).min(1),
        label: z.string().optional(),
        enabled: z.boolean().default(true),
      })
      .parse(req.body);

    const secret = Array.from({ length: 32 }, () =>
      Math.floor(Math.random() * 36).toString(36)
    ).join('');
    const subscription = await webhookSubscriptionRepository.create({
      data: { orgId, ...body, secret },
    });

    res.status(201).json({ subscription });
  } catch (err) {
    next(err);
  }
});

webhookSubscriptionsRouter.put('/:orgId/:id', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const id = (req.params as Record<string, string>).id;
    const body = z
      .object({
        url: z.string().url().optional(),
        events: z.array(z.enum(EVENT_TYPES)).min(1).optional(),
        label: z.string().optional().nullable(),
        enabled: z.boolean().optional(),
      })
      .parse(req.body);

    const subscription = await webhookSubscriptionRepository.update({
      where: { id },
      data: body,
    });

    res.json({ subscription });
  } catch (err) {
    next(err);
  }
});

webhookSubscriptionsRouter.delete('/:orgId/:id', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    await webhookSubscriptionRepository.delete({
      where: { id: (req.params as Record<string, string>).id },
    });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});
