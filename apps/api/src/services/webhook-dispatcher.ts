import crypto from 'crypto';
import { prisma } from '../lib/prisma.js';
import { jobQueue } from '../lib/queue.js';

export type WebhookEvent =
  | 'service.deployed'
  | 'service.destroyed'
  | 'backup.completed'
  | 'backup.failed'
  | 'alert.created'
  | 'alert.acknowledged'
  | 'server.connected'
  | 'server.disconnected'
  | 'job.completed'
  | 'job.failed';

export async function dispatchWebhook(event: WebhookEvent, orgId: string, payload: Record<string, unknown>): Promise<void> {
  const subscriptions = await prisma.webhookSubscription.findMany({
    where: { orgId, enabled: true, events: { has: event } },
  });

  for (const sub of subscriptions) {
    await jobQueue.add(
      'webhook-dispatch',
      {
        subscriptionId: sub.id,
        url: sub.url,
        secret: sub.secret,
        event,
        payload,
      },
      { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
    );
  }
}

export function signPayload(secret: string, body: string): string {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}
