import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../repositories/support.js', () => ({
  supportTicketRepository: {
    findMany: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../log.js', () => ({
  JobLogger: vi.fn().mockImplementation(function () {
    return {
      info: vi.fn().mockResolvedValue(undefined),
      warn: vi.fn().mockResolvedValue(undefined),
      error: vi.fn().mockResolvedValue(undefined),
      progress: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('../../services/webhook-dispatcher.js', () => ({
  dispatchWebhook: vi.fn().mockResolvedValue(undefined),
}));

import { Job } from 'bullmq';
import { supportTicketRepository } from '../../repositories/support.js';
import { dispatchWebhook } from '../../services/webhook-dispatcher.js';
import { handleSupportSlaMonitor } from './support-sla-monitor.js';

describe('handleSupportSlaMonitor (F-P8-006)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('dispatches webhook for breached first-response SLA', async () => {
    const createdAt = new Date(Date.now() - 5 * 60 * 60 * 1000);
    (supportTicketRepository.findMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'ticket-1',
        orgId: 'org-1',
        slaHours: 4,
        createdAt,
        respondedAt: null,
        resolvedAt: null,
      },
    ]);

    await handleSupportSlaMonitor({ data: { jobId: 'sla-1' } } as unknown as Job);

    expect(dispatchWebhook).toHaveBeenCalledWith(
      'support.sla_breached',
      'org-1',
      expect.objectContaining({ ticketId: 'ticket-1', type: 'first_response' })
    );
  });

  it('dispatches webhook for breached resolution SLA', async () => {
    const respondedAt = new Date(Date.now() - 5 * 60 * 60 * 1000);
    (supportTicketRepository.findMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'ticket-2',
        orgId: 'org-1',
        slaHours: 4,
        createdAt: new Date(Date.now() - 10 * 60 * 60 * 1000),
        respondedAt,
        resolvedAt: null,
      },
    ]);

    await handleSupportSlaMonitor({ data: { jobId: 'sla-2' } } as unknown as Job);

    expect(dispatchWebhook).toHaveBeenCalledWith(
      'support.sla_breached',
      'org-1',
      expect.objectContaining({ ticketId: 'ticket-2', type: 'resolution' })
    );
  });

  it('ignores resolved tickets', async () => {
    (supportTicketRepository.findMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'ticket-3',
        orgId: 'org-1',
        slaHours: 4,
        createdAt: new Date(Date.now() - 10 * 60 * 60 * 1000),
        respondedAt: null,
        resolvedAt: new Date(),
      },
    ]);

    await handleSupportSlaMonitor({ data: { jobId: 'sla-3' } } as unknown as Job);

    expect(dispatchWebhook).not.toHaveBeenCalled();
  });
});
