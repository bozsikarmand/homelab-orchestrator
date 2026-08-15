import { randomUUID } from 'crypto';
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
import { prisma } from '../lib/prisma.js';
import { AppError } from '../middleware/error.js';

const ANONYMIZED_DOMAIN = 'anonymized.local';
const EMAIL_REGEX = /[^\s@]+@[^\s@]+\.[^\s@]+/g;

function anonymizedEmail(): string {
  return `deleted-user-${randomUUID()}@${ANONYMIZED_DOMAIN}`;
}

function redactPii(text: string): string {
  return text.replace(EMAIL_REGEX, '[REDACTED]');
}

/**
 * Anonymise / pseudonymise a user account for GDPR right to erasure.
 * Keeps the user record for referential integrity but strips PII and
 * deletes associated sessions, credentials, and memberships.
 */
export async function anonymizeUserAccount(userId: string): Promise<{
  previousEmailDomain: string;
}> {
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
      'ORG_OWNERSHIP_BLOCKS_DELETION'
    );
  }

  const deletedEmail = anonymizedEmail();

  // F-P3-006: support tickets and comments authored by the user retain PII in
  // free-text fields. Redact email addresses and other identifiers before the
  // user record is pseudonymised.
  const supportTickets = await prisma.supportTicket.findMany({
    where: { requesterId: userId },
  });
  const supportComments = await prisma.supportComment.findMany({
    where: { authorId: userId },
  });

  const ticketUpdates = supportTickets.map((ticket) =>
    prisma.supportTicket.update({
      where: { id: ticket.id },
      data: {
        subject: redactPii(ticket.subject),
        description: redactPii(ticket.description),
      },
    })
  );

  const commentUpdates = supportComments.map((comment) =>
    prisma.supportComment.update({
      where: { id: comment.id },
      data: { body: redactPii(comment.body) },
    })
  );

  await prisma.$transaction([
    auditLogRepository.updateMany({
      where: { userId },
      data: { userEmail: deletedEmail },
    }),
    sessionRepository.deleteMany({ where: { userId } }),
    apiKeyRepository.deleteMany({ where: { userId } }),
    mfaMethodRepository.deleteMany({ where: { userId } }),
    passwordResetTokenRepository.deleteMany({ where: { userId } }),
    userDashboardWidgetRepository.deleteMany({ where: { userId } }),
    userNotificationPreferenceRepository.deleteMany({ where: { userId } }),
    serviceMemberRepository.deleteMany({ where: { userId } }),
    teamMemberRepository.deleteMany({ where: { userId } }),
    orgMemberRepository.deleteMany({ where: { userId } }),
    inviteRepository.deleteMany({ where: { invitedById: userId } }),
    ...ticketUpdates,
    ...commentUpdates,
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

  return { previousEmailDomain: user.email.split('@')[1] };
}
