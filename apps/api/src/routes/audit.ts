import { logger } from '../lib/logger.js';
import { Router } from 'express';
import { AuditAction } from '../generated/prisma/client.js';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { queryAuditLogs } from '../services/audit.js';

export const auditRouter: Router = Router();

// List audit logs for the current org
auditRouter.get('/:orgId', authenticate, requireOrg('ADMIN'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const {
      userId,
      action,
      resource,
      resourceId,
      startDate,
      endDate,
      limit,
      offset,
    } = req.query as Record<string, string>;

    const { logs, total } = await queryAuditLogs({
      orgId,
      userId,
      action: action as AuditAction | undefined,
      resource,
      resourceId,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
      limit: limit ? parseInt(limit, 10) : 50,
      offset: offset ? parseInt(offset, 10) : 0,
    });

    res.json({ logs, total });
  } catch (error) {
    logger.error('Failed to query audit logs:', error);
    res.status(500).json({ error: 'Failed to query audit logs' });
  }
});

// Recent activity feed for dashboard (VIEWER+)
auditRouter.get('/activity/:orgId', authenticate, requireOrg('VIEWER'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const limit = Math.min(Number(req.query.limit) || 20, 100);

    const { logs } = await queryAuditLogs({
      orgId,
      limit,
      offset: 0,
    });

    res.json({ activity: logs });
  } catch (error) {
    logger.error('Failed to query activity feed:', error);
    res.status(500).json({ error: 'Failed to query activity feed' });
  }
});
