import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_xxx';
  process.env.STRIPE_PRICE_PRO = 'price_pro';
  process.env.STRIPE_PRICE_ENTERPRISE = 'price_ent';
});

const stripeInstanceMock = vi.hoisted(() => ({
  customers: { create: vi.fn() },
  checkout: { sessions: { create: vi.fn() } },
  billingPortal: { sessions: { create: vi.fn() } },
}));

vi.mock('stripe', () => ({
  default: vi.fn(function () {
    return stripeInstanceMock;
  }),
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: repoMockH(['update', 'findFirst']),
}));
vi.mock('../repositories/server.js', () => ({ serverRepository: repoMockH(['count']) }));
vi.mock('../repositories/service.js', () => ({ serviceRepository: repoMockH(['count']) }));

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    organization: {
      findUniqueOrThrow: vi.fn(),
    },
  },
}));

vi.mock('../lib/redis.js', () => ({
  redis: {
    get: vi.fn(),
    set: vi.fn().mockResolvedValue('OK'),
  },
}));

vi.mock('../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { organizationRepository } from '../repositories/organization.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import {
  createCheckoutSession,
  createPortalSession,
  getPlanInfo,
  handleStripeWebhook,
  isBillingEnabled,
  PLAN_LIMITS,
} from './billing.js';

const orgFind = (prisma.organization as any).findUniqueOrThrow as ReturnType<typeof vi.fn>;
const redisGet = redis.get as unknown as ReturnType<typeof vi.fn>;
const orgs = organizationRepository as any;

describe('billing service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redisGet.mockResolvedValue(null); // events not yet processed
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reports billing enabled from the Stripe key env', () => {
    expect(isBillingEnabled()).toBe(true);
    vi.stubEnv('STRIPE_SECRET_KEY', '');
    expect(isBillingEnabled()).toBe(false);
  });

  it('reuses an existing Stripe customer', async () => {
    orgFind.mockResolvedValue({ stripeCustomerId: 'cus_existing', members: [] });
    stripeInstanceMock.billingPortal.sessions.create.mockResolvedValue({
      url: 'https://portal.stripe/session',
    });

    const url = await createPortalSession('org-1', 'https://app/settings');
    expect(stripeInstanceMock.customers.create).not.toHaveBeenCalled();
    expect(stripeInstanceMock.billingPortal.sessions.create).toHaveBeenCalledWith({
      customer: 'cus_existing',
      return_url: 'https://app/settings',
    });
    expect(url).toBe('https://portal.stripe/session');
  });

  it('creates and persists a customer from the org owner', async () => {
    orgFind.mockResolvedValue({
      id: 'org-1',
      name: 'Acme',
      slug: 'acme',
      stripeCustomerId: null,
      members: [{ user: { email: 'owner@acme.dev', name: 'Owner' } }],
    });
    stripeInstanceMock.customers.create.mockResolvedValue({ id: 'cus_new' });
    stripeInstanceMock.checkout.sessions.create.mockResolvedValue({
      url: 'https://checkout.stripe/session',
    });

    const url = await createCheckoutSession('org-1', 'PRO', 'https://app/ok', 'https://app/cancel');

    expect(stripeInstanceMock.customers.create).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'owner@acme.dev',
        metadata: { orgId: 'org-1', orgSlug: 'acme' },
      })
    );
    expect(orgs.update).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      data: { stripeCustomerId: 'cus_new' },
    });
    expect(stripeInstanceMock.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: 'cus_new',
        mode: 'subscription',
        line_items: [{ price: 'price_pro', quantity: 1 }],
      })
    );
    expect(url).toBe('https://checkout.stripe/session');
  });

  it('throws when no price is configured for the plan', async () => {
    // STRIPE_PRICES is read at module load — reset modules and load without
    // the ENTERPRISE price env to hit the guard
    vi.unstubAllEnvs();
    vi.doUnmock('stripe');
    vi.resetModules();
    delete process.env.STRIPE_PRICE_ENTERPRISE;
    const billing = await import('./billing.js');
    orgFind.mockResolvedValue({ stripeCustomerId: 'cus_1', members: [] });

    await expect(
      billing.createCheckoutSession('org-1', 'ENTERPRISE', 'https://ok', 'https://cancel')
    ).rejects.toThrow(/No Stripe price configured/);
  });

  it('upgrades the plan on checkout completion', async () => {
    await handleStripeWebhook({
      id: 'evt_1',
      type: 'checkout.session.completed',
      data: {
        object: { metadata: { orgId: 'org-1', plan: 'PRO' }, subscription: 'sub_1' },
      },
    } as any);

    expect(orgs.update).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      data: { plan: 'PRO', stripeSubscriptionId: 'sub_1' },
    });
    expect(redis.set).toHaveBeenCalledWith('stripe:processed:evt_1', '1', 'EX', expect.any(Number));
  });

  it('skips already-processed events (idempotency)', async () => {
    redisGet.mockResolvedValue('1');
    await handleStripeWebhook({
      id: 'evt_dup',
      type: 'checkout.session.completed',
      data: { object: { metadata: { orgId: 'org-1', plan: 'PRO' } } },
    } as any);
    expect(orgs.update).not.toHaveBeenCalled();
  });

  it('maps subscription lifecycle events to plan changes', async () => {
    await handleStripeWebhook({
      id: 'evt_2',
      type: 'customer.subscription.updated',
      data: { object: { metadata: { orgId: 'org-1', plan: 'ENTERPRISE' }, status: 'active' } },
    } as any);
    expect(orgs.update).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      data: { plan: 'ENTERPRISE' },
    });

    await handleStripeWebhook({
      id: 'evt_3',
      type: 'customer.subscription.deleted',
      data: { object: { metadata: { orgId: 'org-1' } } },
    } as any);
    expect(orgs.update).toHaveBeenLastCalledWith({
      where: { id: 'org-1' },
      data: { plan: 'FREE', stripeSubscriptionId: null },
    });
  });

  it('warns on failed payments for known customers', async () => {
    orgs.findFirst.mockResolvedValue({ id: 'org-1', slug: 'acme' });
    const { logger } = await import('../lib/logger.js');

    await handleStripeWebhook({
      id: 'evt_4',
      type: 'invoice.payment_failed',
      data: { object: { customer: 'cus_1' } },
    } as any);

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('acme'));
  });

  it('aggregates plan limits with current usage', async () => {
    orgFind.mockResolvedValue({
      plan: 'FREE',
      stripeCustomerId: 'cus_1',
      stripeSubscriptionId: null,
    });
    (serverRepository as any).count.mockResolvedValue(1);
    (serviceRepository as any).count.mockResolvedValue(2);

    const info = await getPlanInfo('org-1');

    expect(info.plan).toBe('FREE');
    expect(info.limits).toEqual(PLAN_LIMITS.FREE);
    expect(info.usage).toEqual({ servers: 1, services: 2 });
    expect(info.hasSubscription).toBe(false);
    expect(info.billingEnabled).toBe(true);
  });
});
