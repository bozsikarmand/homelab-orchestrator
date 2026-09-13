import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireResourceScope } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { AppError } from '../middleware/error.js';
import { auditRequest } from '../services/audit.js';
import {
  createSupportTicket,
  listOrgSupportTickets,
  getSupportTicket,
  addSupportComment,
  resolveSupportTicket,
} from '../services/support.js';

export const supportRouter: Router = Router();

supportRouter.use(authenticate);
supportRouter.use(requireResourceScope('support'));

const createTicketSchema = z.object({
  subject: z.string().min(1).max(200),
  description: z.string().min(1).max(5000),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
});

const addCommentSchema = z.object({
  body: z.string().min(1).max(5000),
});

// List tickets for the org
supportRouter.get('/org/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const tickets = await listOrgSupportTickets(orgId);
    res.json({ tickets });
  } catch (err) {
    next(err);
  }
});

// Create a ticket
supportRouter.post('/org/:orgId', requireOrg('MEMBER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const userId = req.user!.userId;
    const body = createTicketSchema.parse(req.body);

    const ticket = await createSupportTicket({
      orgId,
      requesterId: userId,
      subject: body.subject,
      description: body.description,
      priority: body.priority,
    });

    await auditRequest(req, {
      action: 'SUPPORT_TICKET_CREATED',
      resource: 'support_ticket',
      resourceId: ticket.id,
      details: { subject: ticket.subject, priority: ticket.priority },
    });

    res.status(201).json(ticket);
  } catch (err) {
    next(err);
  }
});

// Get a ticket with comments
supportRouter.get('/:ticketId', async (req, res, next) => {
  try {
    const ticketId = (req.params as Record<string, string>).ticketId;
    const ticket = await getSupportTicket(ticketId, req.user!.userId, req.user!.isPlatformAdmin);
    res.json(ticket);
  } catch (err) {
    next(err);
  }
});

// Add a comment
supportRouter.post('/:ticketId/comments', async (req, res, next) => {
  try {
    const ticketId = (req.params as Record<string, string>).ticketId;
    const userId = req.user!.userId;
    const body = addCommentSchema.parse(req.body);

    const comment = await addSupportComment({
      ticketId,
      authorId: userId,
      body: body.body,
      isPlatformAdmin: req.user!.isPlatformAdmin || false,
    });

    await auditRequest(req, {
      action: 'SUPPORT_COMMENT_CREATED',
      resource: 'support_ticket',
      resourceId: ticketId,
      details: { commentId: comment.id },
    });

    res.status(201).json(comment);
  } catch (err) {
    next(err);
  }
});

// Resolve a ticket (platform admin or org admin)
supportRouter.post('/:ticketId/resolve', async (req, res, next) => {
  try {
    const ticketId = (req.params as Record<string, string>).ticketId;
    const ticket = await resolveSupportTicket(
      ticketId,
      req.user!.userId,
      req.user!.isPlatformAdmin
    );

    await auditRequest(req, {
      action: 'SUPPORT_TICKET_RESOLVED',
      resource: 'support_ticket',
      resourceId: ticket.id,
    });

    res.json(ticket);
  } catch (err) {
    next(err);
  }
});
