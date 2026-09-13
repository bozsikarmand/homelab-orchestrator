import { vi, describe, it, expect, beforeEach } from 'vitest';

const mockRedisGet = vi.hoisted(() => vi.fn());
const mockRedisSet = vi.hoisted(() => vi.fn());

vi.mock('../lib/redis.js', () => ({
  redis: {
    get: mockRedisGet,
    set: mockRedisSet,
  },
}));

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: {
    update: vi.fn().mockResolvedValue({}),
    findFirst: vi.fn(),
  },
}));

import { redis } from '../lib/redis.js';
import { organizationRepository } from '../repositories/organization.js';
import { handleStripeWebhook } from './billing.js';

const mockOrgRepo = organizationRepository as unknown as {
  update: ReturnType<typeof vi.fn>;
};

describe('handleStripeWebhook (F-P8-008)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisGet.mockResolvedValue(null);
    mockRedisSet.mockResolvedValue('OK');
  });

  it('processes a checkout.session.completed event', async () => {
    const event = {
      id: 'evt_123',
      type: 'checkout.session.completed',
      data: {
        object: {
          metadata: { orgId: 'org-1', plan: 'PRO' },
          subscription: 'sub_123',
        },
      },
    } as any;

    await handleStripeWebhook(event);

    expect(mockOrgRepo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'org-1' },
        data: expect.objectContaining({ plan: 'PRO', stripeSubscriptionId: 'sub_123' }),
      })
    );
    expect(redis.set).toHaveBeenCalledWith(
      'stripe:processed:evt_123',
      '1',
      'EX',
      expect.any(Number)
    );
  });

  it('skips duplicate events and does not re-apply side effects', async () => {
    mockRedisGet.mockResolvedValue('1');
    const event = {
      id: 'evt_dup',
      type: 'customer.subscription.deleted',
      data: { object: { metadata: { orgId: 'org-1' } } },
    } as any;

    await handleStripeWebhook(event);

    expect(mockOrgRepo.update).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });
});
