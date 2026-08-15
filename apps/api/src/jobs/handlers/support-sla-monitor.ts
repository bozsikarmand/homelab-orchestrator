import { supportTicketRepository } from '../../repositories/support.js';
import { Job } from 'bullmq';
import { JobLogger } from '../log.js';
import { dispatchWebhook } from '../../services/webhook-dispatcher.js';

interface SlaTicket {
  id: string;
  orgId: string;
  slaHours: number;
  createdAt: Date;
  respondedAt: Date | null;
  resolvedAt: Date | null;
}

function addHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

function checkSla(ticket: SlaTicket): {
  breached: boolean;
  warning: boolean;
  deadline: Date;
  type: 'first_response' | 'resolution';
} | null {
  if (ticket.resolvedAt) return null;

  const now = new Date();

  if (!ticket.respondedAt) {
    const deadline = addHours(ticket.createdAt, ticket.slaHours);
    return {
      deadline,
      type: 'first_response',
      breached: now > deadline,
      warning: now > addHours(deadline, -1),
    };
  }

  const deadline = addHours(ticket.respondedAt, ticket.slaHours);
  return {
    deadline,
    type: 'resolution',
    breached: now > deadline,
    warning: now > addHours(deadline, -1),
  };
}

export async function handleSupportSlaMonitor(job: Job): Promise<void> {
  const { jobId } = job.data as { jobId: string };
  const logger = new JobLogger(jobId);

  const openTickets = await supportTicketRepository.findMany({
    where: {
      status: { in: ['OPEN', 'PENDING'] },
    },
    select: {
      id: true,
      orgId: true,
      slaHours: true,
      createdAt: true,
      respondedAt: true,
      resolvedAt: true,
    },
  });

  let breached = 0;
  let warned = 0;

  for (const ticket of openTickets) {
    const result = checkSla(ticket);
    if (!result) continue;

    const payload = {
      ticketId: ticket.id,
      orgId: ticket.orgId,
      slaHours: ticket.slaHours,
      deadline: result.deadline.toISOString(),
      type: result.type,
    };

    if (result.breached) {
      breached++;
      await logger.warn(`SLA breached for ticket ${ticket.id} (${result.type})`);
      await dispatchWebhook('support.sla_breached', ticket.orgId, payload).catch(() => {});
    } else if (result.warning) {
      warned++;
      await logger.info(`SLA warning for ticket ${ticket.id} (${result.type})`);
      await dispatchWebhook('support.sla_warning', ticket.orgId, payload).catch(() => {});
    }
  }

  await logger.info(`SLA monitor complete: ${breached} breached, ${warned} warning`);
}
