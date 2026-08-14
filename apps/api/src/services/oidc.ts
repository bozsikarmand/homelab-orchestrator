import { orgMemberRepository } from '../repositories/orgMember.js';
import { organizationRepository } from '../repositories/organization.js';
import { sessionRepository } from '../repositories/session.js';
import { userRepository } from '../repositories/user.js';
import * as client from 'openid-client';
import { prisma } from '../lib/prisma.js';
import {
  generateAccessToken,
  generateRefreshToken,
  getRefreshTokenExpiry,
  hashRefreshToken,
} from '../utils/jwt.js';

export interface OidcProviderConfig {
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes?: string[];
  roleMapping?: Record<string, string>; // OIDC claim value → OrgRole
}

interface OidcLoginResult {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    email: string;
    name: string;
    isPlatformAdmin: boolean;
  };
  orgs: Array<{
    id: string;
    name: string;
    slug: string;
    role: string;
  }>;
  currentOrg: {
    id: string;
    name: string;
    slug: string;
    role: string;
  } | null;
  isNewUser: boolean;
}

// Cache discovered OIDC configs
const configCache = new Map<string, client.Configuration>();

async function getOidcConfig(
  issuerUrl: string,
  clientId: string,
  clientSecret: string
): Promise<client.Configuration> {
  const cacheKey = `${issuerUrl}:${clientId}`;
  const cached = configCache.get(cacheKey);
  if (cached) return cached;

  const config = await client.discovery(new URL(issuerUrl), clientId, clientSecret);

  configCache.set(cacheKey, config);
  return config;
}

/**
 * Build the OIDC authorization URL for a given org.
 */
export async function getAuthorizationUrl(
  orgId: string,
  state: string,
  nonce: string
): Promise<string> {
  const oidcConfig = await getOrgOidcConfig(orgId);
  if (!oidcConfig) {
    throw new Error('OIDC not configured for this organization');
  }

  const config = await getOidcConfig(
    oidcConfig.issuerUrl,
    oidcConfig.clientId,
    oidcConfig.clientSecret
  );
  const scopes = oidcConfig.scopes || ['openid', 'profile', 'email'];

  const params = new URLSearchParams({
    redirect_uri: oidcConfig.redirectUri,
    scope: scopes.join(' '),
    response_type: 'code',
    state,
    nonce,
  });

  return client.buildAuthorizationUrl(config, params).href;
}

/**
 * Handle the OIDC callback — exchange code for tokens, create/update user.
 */
export async function handleCallback(
  orgId: string,
  callbackUrl: URL,
  expectedState: string,
  expectedNonce: string,
  userAgent?: string,
  ipAddress?: string
): Promise<OidcLoginResult> {
  const oidcConfig = await getOrgOidcConfig(orgId);
  if (!oidcConfig) {
    throw new Error('OIDC not configured for this organization');
  }

  const config = await getOidcConfig(
    oidcConfig.issuerUrl,
    oidcConfig.clientId,
    oidcConfig.clientSecret
  );

  const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
    expectedState,
    expectedNonce,
    idTokenExpected: true,
  });

  const claims = tokens.claims();
  if (!claims) {
    throw new Error('No ID token claims received');
  }

  const sub = claims.sub;
  const email = claims.email as string | undefined;
  const name =
    (claims.name as string | undefined) ||
    (claims.preferred_username as string | undefined) ||
    email;

  if (!email) {
    throw new Error('Email claim not present in OIDC response. Ensure "email" scope is requested.');
  }

  // Determine role from claims
  let role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER' = 'MEMBER';
  if (oidcConfig.roleMapping) {
    const groups = (claims.groups as string[] | undefined) || [];
    const roles = (claims.roles as string[] | undefined) || [];
    const allClaims = [...groups, ...roles];

    for (const [claimValue, mappedRole] of Object.entries(oidcConfig.roleMapping)) {
      if (allClaims.includes(claimValue)) {
        role = mappedRole as typeof role;
        break;
      }
    }
  }

  // Find or create user
  let isNewUser = false;
  let user = await userRepository.findFirst({
    where: {
      OR: [{ oidcSubject: sub }, { email }],
    },
    include: {
      orgMemberships: {
        include: { org: { select: { id: true, name: true, slug: true } } },
      },
    },
  });

  if (!user) {
    // Auto-provision new user
    isNewUser = true;
    user = await userRepository.create({
      data: {
        email,
        name: name || email,
        oidcSubject: sub,
        // No password — SSO-only user
      },
      include: {
        orgMemberships: {
          include: { org: { select: { id: true, name: true, slug: true } } },
        },
      },
    });
  } else if (!user.oidcSubject) {
    // Link existing user to OIDC subject
    user = await userRepository.update({
      where: { id: user.id },
      data: { oidcSubject: sub },
      include: {
        orgMemberships: {
          include: { org: { select: { id: true, name: true, slug: true } } },
        },
      },
    });
  }

  // Ensure user is member of this org
  const existingMembership = user.orgMemberships.find((m) => m.orgId === orgId);
  if (!existingMembership) {
    await orgMemberRepository.create({
      data: {
        orgId,
        userId: user.id,
        role,
      },
    });
    // Reload memberships
    user = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      include: {
        orgMemberships: {
          include: { org: { select: { id: true, name: true, slug: true } } },
        },
      },
    });
  }

  const defaultMembership =
    user.orgMemberships.find((m) => m.orgId === orgId) || user.orgMemberships[0];

  const accessToken = generateAccessToken({
    userId: user.id,
    email: user.email,
    orgId: defaultMembership?.org.id,
    orgRole: defaultMembership?.role,
  });

  const refreshToken = generateRefreshToken();

  await sessionRepository.create({
    data: {
      userId: user.id,
      refreshToken: hashRefreshToken(refreshToken),
      expiresAt: getRefreshTokenExpiry(),
      userAgent,
      ipAddress,
    },
  });

  return {
    accessToken,
    refreshToken,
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
    currentOrg: defaultMembership
      ? {
          id: defaultMembership.org.id,
          name: defaultMembership.org.name,
          slug: defaultMembership.org.slug,
          role: defaultMembership.role,
        }
      : null,
    isNewUser,
  };
}

/**
 * Get OIDC config from org settings.
 */
async function getOrgOidcConfig(orgId: string): Promise<OidcProviderConfig | null> {
  const org = await organizationRepository.findUnique({
    where: { id: orgId },
    select: { settings: true },
  });

  if (!org) return null;

  const settings = org.settings as Record<string, any>;
  const oidc = settings?.oidc;
  if (!oidc?.issuerUrl || !oidc?.clientId || !oidc?.clientSecret) return null;

  return {
    issuerUrl: oidc.issuerUrl,
    clientId: oidc.clientId,
    clientSecret: oidc.clientSecret,
    redirectUri:
      oidc.redirectUri || `${process.env.APP_URL || 'http://localhost:5173'}/auth/oidc/callback`,
    scopes: oidc.scopes,
    roleMapping: oidc.roleMapping,
  };
}

/**
 * Check if an org has OIDC configured.
 */
export async function isOidcEnabled(orgId: string): Promise<boolean> {
  const config = await getOrgOidcConfig(orgId);
  return config !== null;
}

/**
 * Clear cached OIDC config (call after settings change).
 */
export function clearOidcCache(orgId?: string) {
  if (orgId) {
    // Remove all entries (we don't track orgId → cache key mapping)
    configCache.clear();
  } else {
    configCache.clear();
  }
}
