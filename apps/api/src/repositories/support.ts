import { prisma } from '../lib/prisma.js';

export const supportTicketRepository = prisma.supportTicket;
export const supportCommentRepository = prisma.supportComment;
