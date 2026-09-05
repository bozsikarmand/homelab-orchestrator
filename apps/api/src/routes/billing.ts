import { logger } from '../lib/logger.js';
import { Router, raw } from 'express';
import { z } from 'zod';
import Stripe from 'stripe';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import {
  isBillingEnabled,
  createCheckoutSession,
  createPortalSession,
  handleStripeWebhook,
  getPlanInfo,
  PLAN_LIMITS,
} from '../services/billing.js';
import {
  isSelfHosted,
  getLicenseStatus,
  activateLicense,
  generateLicenseKey,
  checkPlanLimit,
} from '../services/license.js';
import { requirePlatformAdmin } from '../middleware/auth.js';
import { audit, getAuditContext } from '../services/audit.js';

const checkoutSchema = z.object({ plan: z.enum(['PRO', 'ENTERPRISE']) });
const licenseActivateSchema = z.object({ key: z.string().min(1) });
const licenseGenerateSchema = z.object({
  orgName: z.string().min(1),
  plan: z.enum(['PRO', 'ENTERPRISE']),
  expiresInDays: z.number().int().positive().optional(),
});

export const billingRouter: Router = Router();

// Get plan info for an org
billingRouter.get('/:orgId/plan', authenticate, requireOrg('VIEWER'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const planInfo = await getPlanInfo(orgId);
    res.json(planInfo);
  } catch (error) {
    logger.error('Failed to get plan info:', error);
    res.status(500).json({ error: 'Failed to get plan info' });
  }
});

// Get plan limits reference
billingRouter.get('/plans', (_req, res) => {
  res.json({
    plans: Object.entries(PLAN_LIMITS).map(([plan, limits]) => ({
      plan,
      ...limits,
    })),
  });
});

// Create checkout session (SaaS mode)
billingRouter.post('/:orgId/checkout', authenticate, requireOrg('OWNER'), async (req, res) => {
  try {
    if (!isBillingEnabled()) {
      return res.status(400).json({ error: 'Billing is not enabled (self-hosted mode)' });
    }

    const { plan } = checkoutSchema.parse(req.body);

    const orgId = (req.params as Record<string, string>).orgId;
    const appUrl = process.env.APP_URL || 'http://localhost:5173';

    const url = await createCheckoutSession(
      orgId,
      plan,
      `${appUrl}/settings?billing=success`,
      `${appUrl}/settings?billing=cancelled`
    );

    res.json({ url });
  } catch (error) {
    logger.error('Failed to create checkout session:', error);
    res.status(500).json({ error: 'Failed to create checkout session' });
  }
});

// Create portal session (SaaS mode — manage subscription)
billingRouter.post('/:orgId/portal', authenticate, requireOrg('OWNER'), async (req, res) => {
  try {
    if (!isBillingEnabled()) {
      return res.status(400).json({ error: 'Billing is not enabled' });
    }

    const orgId = (req.params as Record<string, string>).orgId;
    const appUrl = process.env.APP_URL || 'http://localhost:5173';
    const url = await createPortalSession(orgId, `${appUrl}/settings`);

    res.json({ url });
  } catch (error) {
    logger.error('Failed to create portal session:', error);
    res.status(500).json({ error: 'Failed to create portal session' });
  }
});

// Check plan limits
billingRouter.get(
  '/:orgId/limits/:resource',
  authenticate,
  requireOrg('MEMBER'),
  async (req, res) => {
    try {
      const params = req.params as Record<string, string>;
      const resource = params.resource;
      if (resource !== 'servers' && resource !== 'services') {
        return res.status(400).json({ error: 'Invalid resource type' });
      }

      const orgId = params.orgId;
      const result = await checkPlanLimit(orgId, resource);
      res.json(result);
    } catch (error) {
      logger.error('Failed to check plan limit:', error);
      res.status(500).json({ error: 'Failed to check plan limit' });
    }
  }
);

// ---------------------------------------------------------------------------
// Self-hosted license endpoints
// ---------------------------------------------------------------------------

// Get license status
billingRouter.get('/:orgId/license', authenticate, requireOrg('ADMIN'), async (_req, res) => {
  try {
    if (!isSelfHosted()) {
      return res.json({ mode: 'saas', message: 'Running in SaaS mode (Stripe billing)' });
    }

    const status = await getLicenseStatus();
    res.json({ mode: 'self-hosted', ...status });
  } catch (error) {
    logger.error('Failed to get license status:', error);
    res.status(500).json({ error: 'Failed to get license status' });
  }
});

// Activate license
billingRouter.post(
  '/:orgId/license/activate',
  authenticate,
  requireOrg('OWNER'),
  async (req, res) => {
    try {
      const { key } = licenseActivateSchema.parse(req.body);

      const status = await activateLicense(key);

      await audit(getAuditContext(req), {
        action: 'CONFIG_UPDATED',
        resource: 'license',
        details: { plan: status.plan, valid: status.valid },
      });

      res.json(status);
    } catch (error) {
      logger.error('Failed to activate license:', error);
      res.status(500).json({ error: 'Failed to activate license' });
    }
  }
);

// Generate license key (platform admin only — for issuing licenses)
billingRouter.post('/license/generate', authenticate, requirePlatformAdmin, async (req, res) => {
  try {
    const { orgName, plan, expiresInDays } = licenseGenerateSchema.parse(req.body);

    const limits = PLAN_LIMITS[plan as keyof typeof PLAN_LIMITS];
    const now = new Date();
    const expiresAt = new Date(now.getTime() + (expiresInDays || 365) * 24 * 60 * 60 * 1000);

    const key = generateLicenseKey({
      orgName,
      plan: plan as 'PRO' | 'ENTERPRISE',
      features: limits.features,
      maxServers: limits.maxServers,
      maxServices: limits.maxServices,
      issuedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    });

    res.json({ key, expiresAt: expiresAt.toISOString() });
  } catch (error) {
    logger.error('Failed to generate license:', error);
    res.status(500).json({ error: 'Failed to generate license' });
  }
});

// ---------------------------------------------------------------------------
// Stripe webhook (raw body required)
// ---------------------------------------------------------------------------

export const stripeWebhookRouter: Router = Router();

stripeWebhookRouter.post('/', raw({ type: 'application/json' }), async (req, res) => {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return res.status(400).json({ error: 'Webhook secret not configured' });
  }

  const sig = req.headers['stripe-signature'] as string;
  if (!sig) {
    return res.status(400).json({ error: 'Missing stripe-signature header' });
  }

  let event: Stripe.Event;
  try {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
    event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
  } catch (err) {
    logger.error('Webhook signature verification failed:', err);
    return res.status(400).json({ error: 'Invalid signature' });
  }

  try {
    await handleStripeWebhook(event);
    res.json({ received: true });
  } catch (error) {
    logger.error('Webhook handler error:', error);
    res.status(500).json({ error: 'Webhook handler failed' });
  }
});
