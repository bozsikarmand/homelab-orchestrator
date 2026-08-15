import { vi, describe, it, expect } from 'vitest';

vi.mock('../repositories/apiKey.js', () => ({ apiKeyRepository: { deleteMany: vi.fn() } }));
vi.mock('../repositories/auditLog.js', () => ({ auditLogRepository: { updateMany: vi.fn() } }));
vi.mock('../repositories/invite.js', () => ({ inviteRepository: { deleteMany: vi.fn() } }));
vi.mock('../repositories/mfaMethod.js', () => ({ mfaMethodRepository: { deleteMany: vi.fn() } }));
vi.mock('../repositories/orgMember.js', () => ({ orgMemberRepository: { deleteMany: vi.fn() } }));
vi.mock('../repositories/passwordResetToken.js', () => ({
  passwordResetTokenRepository: { deleteMany: vi.fn() },
}));
vi.mock('../repositories/serviceMember.js', () => ({
  serviceMemberRepository: { deleteMany: vi.fn() },
}));
vi.mock('../repositories/session.js', () => ({ sessionRepository: { deleteMany: vi.fn() } }));
vi.mock('../repositories/teamMember.js', () => ({ teamMemberRepository: { deleteMany: vi.fn() } }));
vi.mock('../repositories/userDashboardWidget.js', () => ({
  userDashboardWidgetRepository: { deleteMany: vi.fn() },
}));
vi.mock('../repositories/userNotificationPreference.js', () => ({
  userNotificationPreferenceRepository: { deleteMany: vi.fn() },
}));

vi.mock('../repositories/user.js', () => ({
  userRepository: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
}));

const mockSupportTicketFindMany = vi.fn();
const mockSupportTicketUpdate = vi.fn();
const mockSupportCommentFindMany = vi.fn();
const mockSupportCommentUpdate = vi.fn();

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    $transaction: vi.fn((ops: any[]) => Promise.all(ops)),
    supportTicket: {
      findMany: (...args: unknown[]) => mockSupportTicketFindMany(...args),
      update: (...args: unknown[]) => mockSupportTicketUpdate(...args),
    },
    supportComment: {
      findMany: (...args: unknown[]) => mockSupportCommentFindMany(...args),
      update: (...args: unknown[]) => mockSupportCommentUpdate(...args),
    },
  },
}));

import { userRepository } from '../repositories/user.js';
import { anonymizeUserAccount } from './user-deletion.js';

const mockUserRepo = userRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
};

describe('anonymizeUserAccount', () => {
  it('rejects deletion when user owns an organization', async () => {
    mockUserRepo.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'owner@example.com',
      orgMemberships: [{ role: 'OWNER' }],
    });

    await expect(anonymizeUserAccount('user-1')).rejects.toThrow(
      'User owns one or more organizations'
    );
  });

  it('anonymizes a non-owner user', async () => {
    mockUserRepo.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      orgMemberships: [{ role: 'MEMBER' }],
    });
    mockUserRepo.update.mockResolvedValue({});
    mockSupportTicketFindMany.mockResolvedValue([]);
    mockSupportCommentFindMany.mockResolvedValue([]);

    const result = await anonymizeUserAccount('user-1');
    expect(result.previousEmailDomain).toBe('example.com');
    expect(mockUserRepo.update).toHaveBeenCalled();
  });

  it('redacts PII from support tickets and comments (F-P3-006)', async () => {
    mockUserRepo.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      orgMemberships: [{ role: 'MEMBER' }],
    });
    mockUserRepo.update.mockResolvedValue({});
    mockSupportTicketFindMany.mockResolvedValue([
      {
        id: 'ticket-1',
        subject: 'Help for user@example.com',
        description: 'Contact me at old@example.com please',
      },
    ]);
    mockSupportCommentFindMany.mockResolvedValue([
      { id: 'comment-1', body: 'Reached out to other@example.com' },
    ]);

    await anonymizeUserAccount('user-1');

    expect(mockSupportTicketUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ticket-1' },
        data: expect.objectContaining({
          subject: 'Help for [REDACTED]',
          description: 'Contact me at [REDACTED] please',
        }),
      })
    );
    expect(mockSupportCommentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'comment-1' },
        data: expect.objectContaining({ body: 'Reached out to [REDACTED]' }),
      })
    );
  });
});
