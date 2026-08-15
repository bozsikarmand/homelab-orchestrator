import { Request, Response, NextFunction } from 'express';
import { organizationRepository } from '../repositories/organization.js';
import { PLAN_LIMITS } from '../services/billing.js';
import { isBillingEnabled } from '../services/billing.js';

function getOrgIdFromRequest(req: Request): string | undefined {
  const params = req.params as Record<string, string>;
  const body = req.body as Record<string, unknown>;
  return params.orgId || (typeof body.orgId === 'string' ? body.orgId : undefined);
}

export function requireFeature(feature: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Feature gating only applies when billing/SaaS mode is enabled. In
      // self-hosted mode without Stripe, all plan-gated features are available.
      if (!isBillingEnabled()) {
        next();
        return;
      }

      const orgId = getOrgIdFromRequest(req);
      if (!orgId) {
        res.status(400).json({ error: 'Organization ID required for feature check' });
        return;
      }

      const org = await organizationRepository.findUnique({
        where: { id: orgId },
        select: { plan: true },
      });

      if (!org) {
        res.status(404).json({ error: 'Organization not found' });
        return;
      }

      const allowedFeatures = PLAN_LIMITS[org.plan]?.features ?? [];
      if (!allowedFeatures.includes(feature)) {
        res.status(403).json({
          error: 'Feature not available on your plan',
          feature,
          requiredPlan: 'ENTERPRISE',
        });
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
