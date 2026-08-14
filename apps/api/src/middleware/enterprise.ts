import { mfaMethodRepository } from '../repositories/mfaMethod.js';
import { organizationRepository } from '../repositories/organization.js';
import { Request, Response, NextFunction } from 'express';
import { AppError } from './error.js';

/**
 * Enterprise plan enforcement middleware.
 *
 * For organizations on the ENTERPRISE plan, this middleware enforces:
 * 1. SSO-only authentication (Keycloak/OIDC) — bootstrap/local login is blocked
 * 2. MFA is required for all members
 *
 * Attach this middleware after `authenticate()` and `requireOrg()` on routes
 * that should be protected for enterprise orgs.
 */
export function enforceEnterprise() {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) {
        return next(new AppError(401, 'Authentication required', 'UNAUTHORIZED'));
      }

      const orgId = (req.params as Record<string, string>).orgId || req.user?.orgId;
      if (!orgId) {
        return next();
      }

      // Platform admins bypass enterprise checks
      if (req.user?.isPlatformAdmin) {
        return next();
      }

      const org = await organizationRepository.findUnique({
        where: { id: orgId },
        select: { plan: true },
      });

      if (!org || org.plan !== 'ENTERPRISE') {
        return next();
      }

      // 1. Enforce SSO-only (no bootstrap/local auth)
      if (req.user?.authMode === 'bootstrap') {
        return next(
          new AppError(
            403,
            'Enterprise organizations require SSO authentication. Please sign in via your identity provider.',
            'ENTERPRISE_SSO_REQUIRED'
          )
        );
      }

      // 2. Enforce MFA
      const mfaCount = await mfaMethodRepository.count({
        where: { userId, verified: true },
      });

      if (mfaCount === 0) {
        return next(
          new AppError(
            403,
            'Multi-factor authentication is required for this organization. Please set up MFA in your account settings.',
            'ENTERPRISE_MFA_REQUIRED'
          )
        );
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
