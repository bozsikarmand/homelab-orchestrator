import { prisma } from '../../lib/prisma.js';
import { signPayload } from '../../services/webhook-dispatcher.js';
import { JobLogger } from '../log.js';

export async function handleWebhookDispatch(job: { data: { subscriptionId: string; url: string; secret: string; event: string; payload: Record<string, unknown> } }): Promise<void> {
  const { subscriptionId, url, secret, event, payload } = job.data;
  const logger = new JobLogger(subscriptionId);

  const body = JSON.stringify({ event, timestamp: new Date().toISOString(), payload });
  const signature = signPayload(secret, body);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Event': event,
        'X-Webhook-Signature': `sha256=${signature}`,
      },
      body,
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    await logger.info(`Webhook delivered: ${event} -> ${url}`);
  } catch (err: any) {
    await logger.error(`Webhook delivery failed: ${event} -> ${url}: ${err.message}`);
    throw err;
  }
}
