import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    supportTicket: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    supportComment: {
      create: vi.fn(),
    },
    organization: {
      findUnique: vi.fn(),
    },
  },
}));

import { prisma } from '../lib/prisma.js';
import {
  createSupportTicket,
  listOrgSupportTickets,
  getSupportTicket,
} from '../services/support.js';

const mockPrisma = prisma as unknown as {
  supportTicket: {
    create: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  supportComment: {
    create: ReturnType<typeof vi.fn>;
  };
  organization: {
    findUnique: ReturnType<typeof vi.fn>;
  };
};

describe('support service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a ticket for a PRO org with SLA', async () => {
    mockPrisma.organization.findUnique.mockResolvedValue({ plan: 'PRO' });
    mockPrisma.supportTicket.create.mockResolvedValue({
      id: 'ticket-1',
      orgId: 'org-1',
      subject: 'Help',
      priority: 'MEDIUM',
      plan: 'PRO',
      slaHours: 24,
    });

    const ticket = await createSupportTicket({
      orgId: 'org-1',
      requesterId: 'user-1',
      subject: 'Help',
      description: 'I need help',
    });

    expect(ticket.slaHours).toBe(24);
    expect(ticket.plan).toBe('PRO');
  });

  it('rejects ticket creation for FREE plan', async () => {
    mockPrisma.organization.findUnique.mockResolvedValue({ plan: 'FREE' });

    await expect(
      createSupportTicket({
        orgId: 'org-1',
        requesterId: 'user-1',
        subject: 'Help',
        description: 'I need help',
      })
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('lists org tickets', async () => {
    mockPrisma.supportTicket.findMany.mockResolvedValue([
      { id: 'ticket-1', subject: 'Help', status: 'OPEN' },
    ]);

    const tickets = await listOrgSupportTickets('org-1');
    expect(tickets).toHaveLength(1);
  });

  it('returns ticket details for the requester', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      requesterId: 'user-1',
      orgId: 'org-1',
      comments: [],
    });

    const ticket = await getSupportTicket('ticket-1', 'user-1', false);
    expect(ticket.id).toBe('ticket-1');
  });
});
