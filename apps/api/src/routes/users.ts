import { apiKeyRepository } from '../repositories/apiKey.js';
import { auditLogRepository } from '../repositories/auditLog.js';
import { inviteRepository } from '../repositories/invite.js';
import { mfaMethodRepository } from '../repositories/mfaMethod.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { passwordResetTokenRepository } from '../repositories/passwordResetToken.js';
import { serviceMemberRepository } from '../repositories/serviceMember.js';
import { sessionRepository } from '../repositories/session.js';
import { teamMemberRepository } from '../repositories/teamMember.js';
import { userRepository } from '../repositories/user.js';
import { userDashboardWidgetRepository } from '../repositories/userDashboardWidget.js';
import { userNotificationPreferenceRepository } from '../repositories/userNotificationPreference.js';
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

    const user = await userRepository.findUnique({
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
      auditLogRepository.updateMany({
        where: { userId },
        data: { userEmail: deletedEmail },
      }),

      // Invalidate all active sessions and issued credentials.
      sessionRepository.deleteMany({ where: { userId } }),
      apiKeyRepository.deleteMany({ where: { userId } }),
      mfaMethodRepository.deleteMany({ where: { userId } }),
      passwordResetTokenRepository.deleteMany({ where: { userId } }),

      // Remove user-level preferences and memberships.
      userDashboardWidgetRepository.deleteMany({ where: { userId } }),
      userNotificationPreferenceRepository.deleteMany({ where: { userId } }),
      serviceMemberRepository.deleteMany({ where: { userId } }),
      teamMemberRepository.deleteMany({ where: { userId } }),
      orgMemberRepository.deleteMany({ where: { userId } }),
      inviteRepository.deleteMany({ where: { invitedById: userId } }),

      // Pseudonymise the user record itself while keeping it for referential integrity.
      userRepository.update({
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
