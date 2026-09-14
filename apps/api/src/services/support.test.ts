import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../repositories/support.js', () => ({
  supportTicketRepository: {
    create: vi.fn().mockResolvedValue({ id: 't-1' }),
    findUnique: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    update: vi.fn().mockResolvedValue({ id: 't-1', status: 'RESOLVED' }),
  },
  supportCommentRepository: { create: vi.fn().mockResolvedValue({ id: 'c-1' }) },
}));

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: { findUnique: vi.fn() },
}));

import { supportTicketRepository, supportCommentRepository } from '../repositories/support.js';
import { organizationRepository } from '../repositories/organization.js';
import {
  createSupportTicket,
  getSupportTicket,
  addSupportComment,
  resolveSupportTicket,
} from './support.js';

const findOrgMock = organizationRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
const findTicketMock = supportTicketRepository.findUnique as unknown as ReturnType<typeof vi.fn>;

const input = {
  orgId: 'org-1',
  requesterId: 'user-1',
  subject: 'Help',
  description: 'It broke',
};

beforeEach(() => vi.clearAllMocks());

describe('createSupportTicket', () => {
  it('rejects unknown orgs', async () => {
    findOrgMock.mockResolvedValue(null);
    await expect(createSupportTicket(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('gates tickets behind the priority_support feature', async () => {
    findOrgMock.mockResolvedValue({ plan: 'FREE' }); // no priority_support
    await expect(createSupportTicket(input)).rejects.toMatchObject({
      code: 'UPGRADE_REQUIRED',
    });
    expect(supportTicketRepository.create).not.toHaveBeenCalled();
  });

  it('creates the ticket with plan and SLA hours', async () => {
    findOrgMock.mockResolvedValue({ plan: 'ENTERPRISE' });
    await createSupportTicket({ ...input, priority: 'HIGH' as any });
    expect(supportTicketRepository.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-1',
        priority: 'HIGH',
        plan: 'ENTERPRISE',
        slaHours: 4,
      }),
    });
  });
});

describe('getSupportTicket', () => {
  it('throws for missing tickets', async () => {
    findTicketMock.mockResolvedValue(null);
    await expect(getSupportTicket('nope', 'user-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('denies non-admin users who neither requested nor own the org', async () => {
    findTicketMock.mockResolvedValue({ id: 't-1', requesterId: 'user-2', orgId: 'org-9' });
    await expect(getSupportTicket('t-1', 'user-1')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('serves the requester and hides internal comments for non-admins', async () => {
    findTicketMock.mockResolvedValue({ id: 't-1', requesterId: 'user-1', orgId: 'org-1' });
    await getSupportTicket('t-1', 'user-1');
    expect(findTicketMock).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          comments: expect.objectContaining({ where: { isInternal: false } }),
        }),
      })
    );

    findTicketMock.mockClear();
    await getSupportTicket('t-1', 'admin-1', true);
    expect(findTicketMock).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          comments: expect.objectContaining({ where: undefined }),
        }),
      })
    );
  });
});

describe('addSupportComment', () => {
  const commentInput = {
    ticketId: 't-1',
    authorId: 'user-1',
    body: 'more info',
    isPlatformAdmin: false,
  };

  it('throws for missing tickets and denies foreign users', async () => {
    findTicketMock.mockResolvedValue(null);
    await expect(addSupportComment(commentInput)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    findTicketMock.mockResolvedValue({ id: 't-1', requesterId: 'user-2' });
    await expect(addSupportComment(commentInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('marks non-admin comments as public', async () => {
    findTicketMock.mockResolvedValue({ id: 't-1', requesterId: 'user-1', respondedAt: new Date() });
    await addSupportComment(commentInput);
    expect(supportCommentRepository.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ isInternal: false }),
    });
  });

  it('marks the first admin response as internal and starts the SLA clock', async () => {
    findTicketMock.mockResolvedValue({ id: 't-1', requesterId: 'user-1', respondedAt: null });
    await addSupportComment({ ...commentInput, isPlatformAdmin: true });
    expect(supportCommentRepository.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ isInternal: true }),
    });
    expect(supportTicketRepository.update).toHaveBeenCalledWith({
      where: { id: 't-1' },
      data: expect.objectContaining({ status: 'PENDING', respondedAt: expect.any(Date) }),
    });
  });

  it('does not touch respondedAt on later admin replies', async () => {
    findTicketMock.mockResolvedValue({ id: 't-1', requesterId: 'user-1', respondedAt: new Date() });
    await addSupportComment({ ...commentInput, isPlatformAdmin: true });
    expect(supportTicketRepository.update).not.toHaveBeenCalled();
  });
});

describe('resolveSupportTicket', () => {
  it('resolves for the requester and records the timestamp', async () => {
    findTicketMock.mockResolvedValue({ id: 't-1', requesterId: 'user-1' });
    await resolveSupportTicket('t-1', 'user-1');
    expect(supportTicketRepository.update).toHaveBeenCalledWith({
      where: { id: 't-1' },
      data: { status: 'RESOLVED', resolvedAt: expect.any(Date) },
    });
  });

  it('denies foreign non-admin users', async () => {
    findTicketMock.mockResolvedValue({ id: 't-1', requesterId: 'user-2' });
    await expect(resolveSupportTicket('t-1', 'user-1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});
