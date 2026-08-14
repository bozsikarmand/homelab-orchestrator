import { auditLogRepository } from '../repositories/auditLog.js';
import { logger } from '../lib/logger.js';
import { AuditAction, Prisma } from '../generated/prisma/client.js';
import { Request } from 'express';

interface AuditContext {
  userId?: string;
  userEmail?: string;
  orgId?: string;
  ipAddress?: string;
  userAgent?: string;
}

interface AuditEntry {
  action: AuditAction;
  resource: string;
  resourceId?: string;
  details?: Record<string, unknown>;
  success?: boolean;
  error?: string;
}

export function getAuditContext(req: Request): AuditContext {
  return {
    userId: req.user?.userId,
    userEmail: req.user?.email,
    orgId: req.user?.orgId,
    ipAddress: req.ip || req.socket?.remoteAddress,
    userAgent: req.headers['user-agent'],
  };
}

export async function audit(
  context: AuditContext,
  entry: AuditEntry
): Promise<void> {
  try {
    await auditLogRepository.create({
      data: {
        orgId: context.orgId,
        userId: context.userId,
        userEmail: context.userEmail,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        action: entry.action,
        resource: entry.resource,
        resourceId: entry.resourceId,
        details: (entry.details as Prisma.InputJsonValue) || undefined,
        success: entry.success ?? true,
        error: entry.error,
      },
    });
  } catch (error) {
    logger.error('Failed to create audit log:', error);
  }
}

export async function auditRequest(
  req: Request,
  entry: AuditEntry
): Promise<void> {
  await audit(getAuditContext(req), entry);
}

export async function queryAuditLogs(filters: {
  orgId?: string;
  userId?: string;
  action?: AuditAction;
  resource?: string;
  resourceId?: string;
  startDate?: Date;
  endDate?: Date;
  limit?: number;
  offset?: number;
}) {
  const where: Record<string, unknown> = {};

  if (filters.orgId) where.orgId = filters.orgId;
  if (filters.userId) where.userId = filters.userId;
  if (filters.action) where.action = filters.action;
  if (filters.resource) where.resource = filters.resource;
  if (filters.resourceId) where.resourceId = filters.resourceId;

  if (filters.startDate || filters.endDate) {
    where.createdAt = {};
    if (filters.startDate) (where.createdAt as Record<string, Date>).gte = filters.startDate;
    if (filters.endDate) (where.createdAt as Record<string, Date>).lte = filters.endDate;
  }

  const [logs, total] = await Promise.all([
    auditLogRepository.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: filters.limit || 50,
      skip: filters.offset || 0,
    }),
    auditLogRepository.count({ where }),
  ]);

  return { logs, total };
}
