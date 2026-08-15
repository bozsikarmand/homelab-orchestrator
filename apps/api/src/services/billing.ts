import { organizationRepository } from '../repositories/organization.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { logger } from '../lib/logger.js';
import Stripe from 'stripe';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { OrgPlan } from '../generated/prisma/client.js';

// F-P8-008: keep processed Stripe event IDs for idempotency (30 days).
const PROCESSED_EVENT_TTL_SECONDS = 30 * 24 * 60 * 60;

function processedEventKey(eventId: string): string {
  return `stripe:processed:${eventId}`;
}

async function isEventProcessed(eventId: string): Promise<boolean> {
  const existing = await redis.get(processedEventKey(eventId));
  return existing === '1';
}

async function markEventProcessed(eventId: string): Promise<void> {
  await redis.set(processedEventKey(eventId), '1', 'EX', PROCESSED_EVENT_TTL_SECONDS);
}

// Plan limits
export const PLAN_LIMITS: Record<
  OrgPlan,
  { maxServers: number; maxServices: number; features: string[] }
> = {
  FREE: {
    maxServers: 1,
    maxServices: 3,
    features: ['basic_deploy', 'catalog'],
  },
  PRO: {
    maxServers: -1, // unlimited
    maxServices: -1,
    features: ['basic_deploy', 'catalog', 'api_keys', 'mfa', 'priority_support'],
  },
  ENTERPRISE: {
    maxServers: -1,
    maxServices: -1,
    features: [
      'basic_deploy',
      'catalog',
      'api_keys',
      'mfa',
      'sso',
      'saml',
      'audit_export',
      'priority_support',
      'custom_providers',
    ],
  },
};

// Stripe price IDs (configured via env)
const STRIPE_PRICES: Record<string, string> = {
  PRO: process.env.STRIPE_PRICE_PRO || '',
  ENTERPRISE: process.env.STRIPE_PRICE_ENTERPRISE || '',
};

let stripeInstance: Stripe | null = null;

function getStripe(): Stripe {
  if (!stripeInstance) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error('STRIPE_SECRET_KEY not configured');
    stripeInstance = new Stripe(key);
  }
  return stripeInstance;
}

/**
 * Check if billing is enabled (SaaS mode).
 */
export function isBillingEnabled(): boolean {
  return !!process.env.STRIPE_SECRET_KEY;
}

/**
 * Get or create a Stripe customer for an org.
 */
async function getOrCreateCustomer(orgId: string): Promise<string> {
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: orgId },
    include: {
      members: {
        where: { role: 'OWNER' },
        include: { user: { select: { email: true, name: true } } },
        take: 1,
      },
    },
  });

  if (org.stripeCustomerId) return org.stripeCustomerId;

  const stripe = getStripe();
  const owner = org.members[0]?.user;

  const customer = await stripe.customers.create({
    name: org.name,
    email: owner?.email,
    metadata: { orgId: org.id, orgSlug: org.slug },
  });

  await organizationRepository.update({
    where: { id: orgId },
    data: { stripeCustomerId: customer.id },
  });

  return customer.id;
}

/**
 * Create a Stripe Checkout session for upgrading a plan.
 */
export async function createCheckoutSession(
  orgId: string,
  plan: 'PRO' | 'ENTERPRISE',
  successUrl: string,
  cancelUrl: string
): Promise<string> {
  const stripe = getStripe();
  const customerId = await getOrCreateCustomer(orgId);

  const priceId = STRIPE_PRICES[plan];
  if (!priceId) throw new Error(`No Stripe price configured for plan: ${plan}`);

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    mode: 'subscription',
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: successUrl,
    cancel_url: cancelUrl,
    metadata: { orgId, plan },
    subscription_data: {
      metadata: { orgId, plan },
    },
  });

  return session.url!;
}

/**
 * Create a Stripe Customer Portal session for managing subscriptions.
 */
export async function createPortalSession(orgId: string, returnUrl: string): Promise<string> {
  const stripe = getStripe();
  const customerId = await getOrCreateCustomer(orgId);

  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: returnUrl,
  });

  return session.url;
}

/**
 * Handle Stripe webhook events.
 */
export async function handleStripeWebhook(event: Stripe.Event): Promise<void> {
  // F-P8-008: idempotency / replay protection.
  if (await isEventProcessed(event.id)) {
    logger.info(`Stripe event ${event.id} already processed — skipping`);
    return;
  }

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;
      const orgId = session.metadata?.orgId;
      const plan = session.metadata?.plan as OrgPlan | undefined;

      if (orgId && plan) {
        await organizationRepository.update({
          where: { id: orgId },
          data: {
            plan,
            stripeSubscriptionId: session.subscription as string,
          },
        });
      }
      break;
    }

    case 'customer.subscription.updated': {
      const subscription = event.data.object as Stripe.Subscription;
      const orgId = subscription.metadata?.orgId;

      if (orgId) {
        const status = subscription.status;
        if (status === 'active' || status === 'trialing') {
          const plan = (subscription.metadata?.plan as OrgPlan) || 'PRO';
          await organizationRepository.update({
            where: { id: orgId },
            data: { plan },
          });
        }
      }
      break;
    }

    case 'customer.subscription.deleted': {
      const subscription = event.data.object as Stripe.Subscription;
      const orgId = subscription.metadata?.orgId;

      if (orgId) {
        await organizationRepository.update({
          where: { id: orgId },
          data: {
            plan: 'FREE',
            stripeSubscriptionId: null,
          },
        });
      }
      break;
    }

    case 'invoice.payment_failed': {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId = invoice.customer as string;

      const org = await organizationRepository.findFirst({
        where: { stripeCustomerId: customerId },
      });

      if (org) {
        logger.warn(`Payment failed for org ${org.slug} (${org.id})`);
        // Could send email notification here
      }
      break;
    }
  }

  await markEventProcessed(event.id);
}

/**
 * Check if an org can add more servers.
 */
export async function canAddServer(orgId: string): Promise<boolean> {
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { plan: true },
  });

  const limits = PLAN_LIMITS[org.plan];
  if (limits.maxServers === -1) return true;

  const count = await serverRepository.count({ where: { orgId } });
  return count < limits.maxServers;
}

/**
 * Check if an org can deploy more services.
 */
export async function canAddService(orgId: string): Promise<boolean> {
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { plan: true },
  });

  const limits = PLAN_LIMITS[org.plan];
  if (limits.maxServices === -1) return true;

  const count = await serviceRepository.count({ where: { orgId } });
  return count < limits.maxServices;
}

/**
 * Check if an org has access to a specific feature.
 */
export async function hasFeature(orgId: string, feature: string): Promise<boolean> {
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { plan: true },
  });

  return PLAN_LIMITS[org.plan].features.includes(feature);
}

/**
 * Get the current plan info for an org.
 */
export async function getPlanInfo(orgId: string) {
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { plan: true, stripeCustomerId: true, stripeSubscriptionId: true },
  });

  const limits = PLAN_LIMITS[org.plan];
  const serverCount = await serverRepository.count({ where: { orgId } });
  const serviceCount = await serviceRepository.count({ where: { orgId } });

  return {
    plan: org.plan,
    limits,
    usage: {
      servers: serverCount,
      services: serviceCount,
    },
    hasSubscription: !!org.stripeSubscriptionId,
    billingEnabled: isBillingEnabled(),
  };
}
