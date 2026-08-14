import { Router } from 'express';
import { randomUUID } from 'crypto';
import { prisma } from '../lib/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/error.js';
import { auditRequest } from '../services/audit.js';

export const usersRouter: Router = Router();

const ANONYMIZED_DOMAIN = 'anonymized.local';

function anonymizedEmail(): string {
  return `deleted-user-${randomUUID()}@${ANONYMIZED_DOMAIN}`;
}

// Delete / anonymize the current user's account (GDPR right to erasure).
usersRouter.delete('/me', authenticate, async (req, res, next) => {
  try {
    const userId = req.user!.userId;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        orgMemberships: {
          select: { role: true },
        },
      },
    });

    if (!user) {
      throw new AppError(404, 'User not found', 'NOT_FOUND');
    }

    if (user.orgMemberships.some((m) => m.role === 'OWNER')) {
      throw new AppError(
        409,
        'User owns one or more organizations. Transfer ownership or delete the organizations first.',
        'ORG_OWNERSHIP_BLOCKS_DELETION',
      );
    }

    const deletedEmail = anonymizedEmail();

    await prisma.$transaction([
      // Anonymise PII in existing audit logs before clearing user identity.
      prisma.auditLog.updateMany({
        where: { userId },
        data: { userEmail: deletedEmail },
      }),

      // Invalidate all active sessions and issued credentials.
      prisma.session.deleteMany({ where: { userId } }),
      prisma.apiKey.deleteMany({ where: { userId } }),
      prisma.mfaMethod.deleteMany({ where: { userId } }),
      prisma.passwordResetToken.deleteMany({ where: { userId } }),

      // Remove user-level preferences and memberships.
      prisma.userDashboardWidget.deleteMany({ where: { userId } }),
      prisma.userNotificationPreference.deleteMany({ where: { userId } }),
      prisma.serviceMember.deleteMany({ where: { userId } }),
      prisma.teamMember.deleteMany({ where: { userId } }),
      prisma.orgMember.deleteMany({ where: { userId } }),
      prisma.invite.deleteMany({ where: { invitedById: userId } }),

      // Pseudonymise the user record itself while keeping it for referential integrity.
      prisma.user.update({
        where: { id: userId },
        data: {
          email: deletedEmail,
          name: 'Deleted User',
          password: null,
          oidcSubject: null,
          isActive: false,
        },
      }),
    ]);

    await auditRequest(req, {
      action: 'USER_DELETED',
      resource: 'user',
      resourceId: userId,
      details: { anonymized: true, previousEmailDomain: user.email.split('@')[1] },
    });

    res.json({ message: 'User account deleted', userId });
  } catch (err) {
    next(err);
  }
});
