import { prisma } from '../lib/prisma.js';

export const auditLogRepository = prisma.auditLog;
