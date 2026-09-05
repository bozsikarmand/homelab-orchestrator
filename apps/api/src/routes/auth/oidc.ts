import { orgMemberRepository } from '../../repositories/orgMember.js';
import { organizationRepository } from '../../repositories/organization.js';
import { sessionRepository } from '../../repositories/session.js';
import { userRepository } from '../../repositories/user.js';
import { logger } from '../../lib/logger.js';
import { Router } from 'express';
import { z } from 'zod';
import {
  generateAccessToken,
  generateRefreshToken,
  getRefreshTokenExpiry,
  hashRefreshToken,
} from '../../utils/jwt.js';
import { audit, getAuditContext } from '../../services/audit.js';
import { setAuthCookies } from '../../utils/cookies.js';
import { exchangeRateLimit } from '../../middleware/rateLimit.js';

const exchangeSchema = z.object({
  token: z.string().min(1),
  idToken: z.string().optional(),
  nonce: z.string().optional(),
});

export const oidcRouter: Router = Router();

// Keycloak token exchange — frontend sends Keycloak access token, gets user info + org context
oidcRouter.post('/keycloak/exchange', exchangeRateLimit, async (req, res) => {
  try {
    const { token, idToken, nonce } = exchangeSchema.parse(req.body);

    const { ConfigService } = await import('../../services/config.js');
    const configService = new ConfigService();
    const keycloakConfig = await configService.getConfig('auth.keycloak');
    if (!keycloakConfig) {
      return res.status(400).json({ error: 'Keycloak not configured' });
    }

    const parsed = typeof keycloakConfig === 'string' ? JSON.parse(keycloakConfig) : keycloakConfig;
    if (!parsed.clientId) {
      return res.status(500).json({ error: 'Keycloak clientId not configured' });
    }

    const { verifyKeycloakToken, extractKeycloakProfile } = await import('../../utils/jwt.js');
    const payload = await verifyKeycloakToken(token, parsed.issuerUrl, parsed.clientId);
    const profile = extractKeycloakProfile(payload);

    // Require verified email to prevent account takeover via email matching
    if (!profile.emailVerified) {
      return res.status(403).json({ error: 'Email not verified in identity provider' });
    }
    if (!profile.email) {
      return res.status(403).json({ error: 'Email claim missing from identity provider' });
    }

    // Email domain whitelist (if configured)
    const allowedDomains = process.env.ALLOWED_EMAIL_DOMAINS?.split(',')
      .map((d) => d.trim())
      .filter(Boolean);
    if (allowedDomains && allowedDomains.length > 0) {
      const domain = profile.email.split('@')[1]?.toLowerCase();
      if (!domain || !allowedDomains.includes(domain)) {
        return res.status(403).json({ error: 'Email domain not allowed for this organization' });
      }
    }

    // Validate nonce from id_token if provided (replay protection)
    if (idToken) {
      try {
        const idPayload = await verifyKeycloakToken(idToken, parsed.issuerUrl, parsed.clientId);
        if (idPayload.nonce !== nonce) {
          return res.status(400).json({ error: 'Nonce mismatch — possible token replay' });
        }
      } catch (err) {
        logger.warn(
          'Nonce validation failed (id_token verification error):',
          err instanceof Error ? err.message : err
        );
        return res.status(400).json({ error: 'Nonce validation failed' });
      }
    }

    // Find or create user. Never link an existing local account by email alone;
    // require an explicit linking flow to prevent IdP account takeover.
    let provisioningAction: 'returning' | 'linked_existing' | 'new_user' = 'returning';

    let user = await userRepository.findFirst({
      where: { oidcSubject: profile.sub },
      include: {
        orgMemberships: {
          include: { org: { select: { id: true, name: true, slug: true } } },
        },
      },
    });

    if (!user) {
      provisioningAction = 'new_user';
      const newUser = await userRepository.create({
        data: {
          email: profile.email,
          name: profile.name,
          oidcSubject: profile.sub,
          isActive: true,
          isPlatformAdmin: false,
        },
      });

      const defaultOrg = await organizationRepository.findFirst({ where: { slug: 'default' } });
      if (defaultOrg) {
        await orgMemberRepository
          .create({
            data: { orgId: defaultOrg.id, userId: newUser.id, role: 'MEMBER' },
          })
          .catch(() => {});
      }

      user = await userRepository.findUniqueOrThrow({
        where: { id: newUser.id },
        include: {
          orgMemberships: {
            include: { org: { select: { id: true, name: true, slug: true } } },
          },
        },
      });
    }

    if (!user.isActive) {
      return res.status(401).json({ error: 'Account is disabled' });
    }

    const defaultOrg = user.orgMemberships[0];

    // Generate session tokens + set cookies (same as login)
    const accessToken = generateAccessToken({
      userId: user.id,
      email: user.email,
      orgId: defaultOrg?.org.id,
      orgRole: defaultOrg?.role,
    });

    const refreshToken = generateRefreshToken();
    await sessionRepository.create({
      data: {
        userId: user.id,
        refreshToken: hashRefreshToken(refreshToken),
        expiresAt: getRefreshTokenExpiry(),
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
        oidcSid: payload.sid,
      },
    });

    setAuthCookies(res, accessToken, refreshToken);

    await audit(
      { ...getAuditContext(req), userId: user.id, orgId: defaultOrg?.org.id },
      {
        action: 'LOGIN',
        resource: 'auth',
        resourceId: user.id,
        details: {
          provider: 'keycloak',
          provisioningAction,
          oidcSubject: profile.sub,
          email: profile.email,
        },
      }
    );

    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        isPlatformAdmin: user.isPlatformAdmin,
      },
      orgs: user.orgMemberships.map((m) => ({
        id: m.org.id,
        name: m.org.name,
        slug: m.org.slug,
        role: m.role,
      })),
      currentOrg: defaultOrg
        ? {
            id: defaultOrg.org.id,
            name: defaultOrg.org.name,
            slug: defaultOrg.org.slug,
            role: defaultOrg.role,
          }
        : null,
    });
  } catch (error) {
    logger.error('Keycloak exchange failed:', error);
    res.status(401).json({ error: 'Invalid Keycloak token' });
  }
});
