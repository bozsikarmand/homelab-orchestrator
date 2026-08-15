import { Router } from 'express';
import { z } from 'zod';
import { serviceMemberRepository } from '../../repositories/serviceMember.js';
import { requireServiceAccess } from '../../middleware/rbac.js';
import { auditRequest } from '../../services/audit.js';

export const coreMembersRouter: Router = Router({ mergeParams: true });

// List service members
coreMembersRouter.get('/', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const members = await serviceMemberRepository.findMany({
      where: { serviceId },
      include: { user: { select: { id: true, email: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ members });
  } catch (err) {
    next(err);
  }
});

// Add or update service member
coreMembersRouter.put('/', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const schema = z.object({ userId: z.string(), role: z.enum(['VIEWER', 'MEMBER', 'ADMIN']) });
    const { userId, role } = schema.parse(req.body);

    const member = await serviceMemberRepository.upsert({
      where: { serviceId_userId: { serviceId, userId } },
      create: { serviceId, userId, role },
      update: { role },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { memberUpdated: userId, role },
    });

    res.json(member);
  } catch (err) {
    next(err);
  }
});

// Remove service member
coreMembersRouter.delete('/:userId', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const userId = (req.params as Record<string, string>).userId;

    await serviceMemberRepository.deleteMany({ where: { serviceId, userId } });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { memberRemoved: userId },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});
