import { supportTicketRepository, supportCommentRepository } from '../repositories/support.js';
import { organizationRepository } from '../repositories/organization.js';
import { AppError } from '../middleware/error.js';
import { PLAN_LIMITS } from './billing.js';
import type { SupportTicketPriority, SupportTicketStatus } from '../generated/prisma/client.js';

const SLA_HOURS: Record<string, number> = {
  FREE: 72,
  PRO: 24,
  ENTERPRISE: 4,
};

interface CreateTicketInput {
  orgId: string;
  requesterId: string;
  subject: string;
  description: string;
  priority?: SupportTicketPriority;
}

export async function createSupportTicket(input: CreateTicketInput) {
  const org = await organizationRepository.findUnique({
    where: { id: input.orgId },
    select: { plan: true },
  });
  if (!org) throw new AppError(404, 'Organization not found', 'NOT_FOUND');

  const planFeatures = PLAN_LIMITS[org.plan].features;
  if (!planFeatures.includes('priority_support')) {
    throw new AppError(
      403,
      'Support tickets are not available on the FREE plan',
      'UPGRADE_REQUIRED'
    );
  }

  return supportTicketRepository.create({
    data: {
      orgId: input.orgId,
      requesterId: input.requesterId,
      subject: input.subject,
      description: input.description,
      priority: input.priority || 'MEDIUM',
      plan: org.plan,
      slaHours: SLA_HOURS[org.plan] || 24,
    },
  });
}

export async function listOrgSupportTickets(orgId: string) {
  return supportTicketRepository.findMany({
    where: { orgId },
    orderBy: { createdAt: 'desc' },
    include: {
      requester: { select: { id: true, email: true, name: true } },
      _count: { select: { comments: true } },
    },
  });
}

export async function getSupportTicket(
  ticketId: string,
  userId: string,
  isPlatformAdmin?: boolean
) {
  const ticket = await supportTicketRepository.findUnique({
    where: { id: ticketId },
    include: {
      requester: { select: { id: true, email: true, name: true } },
      comments: {
        where: isPlatformAdmin ? undefined : { isInternal: false },
        orderBy: { createdAt: 'asc' },
        include: { author: { select: { id: true, email: true, name: true } } },
      },
    },
  });

  if (!ticket) throw new AppError(404, 'Ticket not found', 'NOT_FOUND');
  if (!isPlatformAdmin && ticket.requesterId !== userId && ticket.orgId !== userId) {
    throw new AppError(403, 'Access denied', 'FORBIDDEN');
  }
  return ticket;
}

interface AddCommentInput {
  ticketId: string;
  authorId: string;
  body: string;
  isPlatformAdmin: boolean;
}

export async function addSupportComment(input: AddCommentInput) {
  const ticket = await supportTicketRepository.findUnique({
    where: { id: input.ticketId },
    select: { id: true, requesterId: true, orgId: true, status: true, respondedAt: true },
  });
  if (!ticket) throw new AppError(404, 'Ticket not found', 'NOT_FOUND');

  if (!input.isPlatformAdmin && ticket.requesterId !== input.authorId) {
    throw new AppError(403, 'Access denied', 'FORBIDDEN');
  }

  const isInternal = input.isPlatformAdmin;
  const comment = await supportCommentRepository.create({
    data: {
      ticketId: input.ticketId,
      authorId: input.authorId,
      body: input.body,
      isInternal,
    },
  });

  // First response marks SLA start
  if (isInternal && !ticket.respondedAt) {
    await supportTicketRepository.update({
      where: { id: input.ticketId },
      data: { respondedAt: new Date(), status: 'PENDING' },
    });
  }

  return comment;
}

export async function resolveSupportTicket(
  ticketId: string,
  userId: string,
  isPlatformAdmin?: boolean
) {
  const ticket = await supportTicketRepository.findUnique({
    where: { id: ticketId },
    select: { id: true, requesterId: true, status: true },
  });
  if (!ticket) throw new AppError(404, 'Ticket not found', 'NOT_FOUND');
  if (!isPlatformAdmin && ticket.requesterId !== userId) {
    throw new AppError(403, 'Access denied', 'FORBIDDEN');
  }

  return supportTicketRepository.update({
    where: { id: ticketId },
    data: { status: 'RESOLVED', resolvedAt: new Date() },
  });
}
