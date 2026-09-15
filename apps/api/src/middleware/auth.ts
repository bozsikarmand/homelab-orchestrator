import { mfaMethodRepository } from '../repositories/mfaMethod.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { organizationRepository } from '../repositories/organization.js';
import { userRepository } from '../repositories/user.js';
import { Request, Response, NextFunction } from 'express';
import {
  verifyBootstrapToken,
  verifyKeycloakToken,
  extractKeycloakProfile,
  JwtPayload,
} from '../utils/jwt.js';
import { validateApiKey, hasScope, ApiKeyRateLimitError } from '../services/api-keys.js';
import { cacheGet, cacheSet, cacheDel } from '../lib/cache.js';
import { logger } from '../lib/logger.js';
import { reqContext } from './requestLogger.js';
import { AppError } from './error.js';
import { ConfigService } from '../services/config.js';

interface AuthUser extends JwtPayload {
  isPlatformAdmin?: boolean;
  isApiKey?: boolean;
  apiKeyScopes?: string[];
  authMode?: 'bootstrap' | 'keycloak';
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const AUTH_MODE_CACHE_KEY = 'cache:auth:mode';

/**
 * Client-facing auth errors stay generic ("Invalid token") so they cannot be
 * used for user enumeration or error probing. The concrete rejection reason is
 * logged server-side (with the request id) for operators instead — fail
 * securely, log verbosely.
 */
function logAuthRejection(req: Request, err: unknown): void {
  const reqId = reqContext.getStore()?.reqId;
  if (err instanceof AppError) {
    logger.warn({ reqId }, `auth rejected: ${err.message} (${err.code})`);
  } else if (err instanceof Error && err.name === 'TokenExpiredError') {
    logger.info({ reqId }, 'auth rejected: token expired');
  } else if (err instanceof Error) {
    logger.warn({ reqId }, `auth rejected: ${err.name}: ${err.message}`);
  } else {
    logger.warn({ reqId }, 'auth rejected: unknown error');
  }
}
// F-P2-014: keep a short TTL so toggling Keycloak is reflected quickly even if
// an invalidation path is missed. Settings/deploy-engine still invalidate explicitly.
const AUTH_MODE_CACHE_TTL_SECONDS = 5;

export async function getAuthMode(): Promise<{
  mode: 'bootstrap' | 'keycloak';
  issuerUrl?: string;
  clientId?: string;
}> {
  const cached = await cacheGet<{
    mode: 'bootstrap' | 'keycloak';
    issuerUrl?: string;
    clientId?: string;
  }>(AUTH_MODE_CACHE_KEY);
  if (cached) return cached;

  const configService = new ConfigService();
  const keycloakConfig = await configService.getConfig('auth.keycloak');

  let result: { mode: 'bootstrap' | 'keycloak'; issuerUrl?: string; clientId?: string };
  if (keycloakConfig) {
    const parsed = typeof keycloakConfig === 'string' ? JSON.parse(keycloakConfig) : keycloakConfig;
    if (parsed.issuerUrl && parsed.enabled) {
      result = { mode: 'keycloak', issuerUrl: parsed.issuerUrl, clientId: parsed.clientId };
    } else {
      result = { mode: 'bootstrap' };
    }
  } else {
    result = { mode: 'bootstrap' };
  }

  await cacheSet(AUTH_MODE_CACHE_KEY, result, AUTH_MODE_CACHE_TTL_SECONDS);
  return result;
}

/** Invalidate the auth mode cache (called after Keycloak deploy/config change). */
export async function invalidateAuthModeCache(): Promise<void> {
  await cacheDel(AUTH_MODE_CACHE_KEY);
}

/**
 * Authenticate via:
 * 1. API key (ho_live_* prefix)
 * 2. Keycloak JWT (RS256, JWKS validated) — production mode
 * 3. Bootstrap JWT (HS256, local secret) — before Keycloak is deployed
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;

    // Read token from Authorization header or httpOnly cookies
    // The mfaToken cookie is scoped to /api/auth/mfa-verify and carries a
    // pre-MFA token (F-P2a-005).
    let token: string | undefined;
    if (authHeader?.startsWith('Bearer ')) {
      token = authHeader.substring(7);
    } else if (req.cookies?.accessToken) {
      token = req.cookies.accessToken;
    } else if (req.cookies?.mfaToken) {
      token = req.cookies.mfaToken;
    }

    if (!token) {
      throw new AppError(401, 'No token provided', 'UNAUTHORIZED');
    }

    // API key detection (works in both modes)
    if (token.startsWith('ho_live_')) {
      // Await so rejections (invalid key, rate limit, disabled account) flow
      // through the catch below into next(err) — a bare return would leave
      // them as unhandled rejections and hang the request.
      return await authenticateApiKey(token, req, next);
    }

    // Always try bootstrap JWT first (used for session cookies in all modes)
    try {
      return await authenticateBootstrap(token, req, next);
    } catch (bootstrapErr) {
      logAuthRejection(req, bootstrapErr);
      // A valid token rejected by org policy (MFA) is not an auth failure —
      // propagate it so the frontend can route to MFA enrollment instead of
      // showing a generic "invalid token" state.
      if (bootstrapErr instanceof AppError && bootstrapErr.code === 'MFA_REQUIRED') {
        throw bootstrapErr;
      }
      // If bootstrap fails, try Keycloak JWT (direct API calls with Keycloak token)
      const { mode, issuerUrl, clientId } = await getAuthMode();
      if (mode === 'keycloak' && issuerUrl) {
        if (!clientId) throw new AppError(500, 'Keycloak clientId not configured', 'CONFIG_ERROR');
        try {
          return await authenticateKeycloak(token, issuerUrl, clientId, req, next);
        } catch (keycloakErr) {
          logAuthRejection(req, keycloakErr);
          throw keycloakErr;
        }
      }
      throw new AppError(401, 'Invalid token', 'INVALID_TOKEN');
    }
  } catch (err) {
    if (err instanceof AppError) return next(err);
    if (err instanceof Error && err.name === 'TokenExpiredError') {
      logger.info({ reqId: reqContext.getStore()?.reqId }, 'auth rejected: token expired');
      return next(new AppError(401, 'Token expired', 'TOKEN_EXPIRED'));
    }
    logger.error({ reqId: reqContext.getStore()?.reqId, err }, 'auth rejected: unexpected error');
    next(new AppError(401, 'Invalid token', 'INVALID_TOKEN'));
  }
}

async function authenticateBootstrap(token: string, req: Request, next: NextFunction) {
  const payload = verifyBootstrapToken(token);
  const user = await userRepository.findUnique({
    where: { id: payload.userId },
    select: { isPlatformAdmin: true, isActive: true },
  });
  if (!user || !user.isActive) {
    throw new AppError(401, 'User not found or inactive', 'UNAUTHORIZED');
  }

  // F-P2a-005: pre-MFA tokens may only reach the MFA verification endpoint.
  if (payload.mfaVerified === false && requestPath(req) !== '/api/auth/mfa-verify') {
    throw new AppError(403, 'MFA verification required', 'MFA_REQUIRED');
  }

  req.user = { ...payload, isPlatformAdmin: user.isPlatformAdmin, authMode: 'bootstrap' };
  if (payload.orgId && payload.mfaVerified !== false) {
    await assertMfaRequired(payload.orgId, payload.userId, requestPath(req), payload.mfaVerified);
  }
  next();
}

export async function authenticateKeycloak(
  token: string,
  issuerUrl: string,
  clientId: string,
  req: Request,
  next: NextFunction
) {
  const keycloakPayload = await verifyKeycloakToken(token, issuerUrl, clientId);
  const profile = extractKeycloakProfile(keycloakPayload);

  // Require verified email
  if (!profile.emailVerified) {
    throw new AppError(401, 'Email not verified in identity provider', 'EMAIL_NOT_VERIFIED');
  }
  if (!profile.email) {
    throw new AppError(401, 'Email claim missing from identity provider', 'EMAIL_MISSING');
  }

  // Auto-provision or find user by OIDC subject only. Do NOT link by email.
  let user = await userRepository.findFirst({
    where: { oidcSubject: profile.sub },
    select: { id: true, email: true, isPlatformAdmin: true, isActive: true, oidcSubject: true },
  });

  if (!user) {
    // Auto-provision new user from Keycloak
    user = await userRepository.create({
      data: {
        email: profile.email,
        name: profile.name,
        oidcSubject: profile.sub,
        isActive: true,
        isPlatformAdmin: false,
      },
      select: { id: true, email: true, isPlatformAdmin: true, isActive: true, oidcSubject: true },
    });

    // Auto-add to default org if exists
    const defaultOrg = await organizationRepository.findFirst({ where: { slug: 'default' } });
    if (defaultOrg) {
      await orgMemberRepository
        .create({
          data: { orgId: defaultOrg.id, userId: user.id, role: 'MEMBER' },
        })
        .catch(() => {}); // ignore if already exists
    }
  }

  if (!user.isActive) {
    throw new AppError(401, 'User account disabled', 'ACCOUNT_DISABLED');
  }

  // Determine org context. For Keycloak tokens we must not default to the
  // user's first membership — that would let a member of org A access org B
  // by swapping the org header/path. Use an explicit org_id token claim when
  // present and validate membership; otherwise leave org context for the
  // route-level requireOrg middleware to resolve from the request.
  let orgId: string | undefined;
  let orgRole: string | undefined;
  const tokenOrgId = (keycloakPayload as any).org_id as string | undefined;
  if (tokenOrgId) {
    const membership = await orgMemberRepository.findUnique({
      where: { orgId_userId: { orgId: tokenOrgId, userId: user.id } },
    });
    if (membership) {
      orgId = membership.orgId;
      orgRole = membership.role;
    }
  }

  req.user = {
    userId: user.id,
    email: user.email,
    orgId,
    orgRole,
    isPlatformAdmin: user.isPlatformAdmin,
    authMode: 'keycloak',
  };
  if (orgId) {
    await assertMfaRequired(orgId, user.id, requestPath(req));
  }
  next();
}

async function authenticateApiKey(key: string, req: Request, next: NextFunction) {
  const result = await validateApiKey(key).catch((err) => {
    if (err instanceof ApiKeyRateLimitError) {
      throw new AppError(429, 'Too many failed API key attempts', 'RATE_LIMITED');
    }
    throw err;
  });

  if (!result) {
    throw new AppError(401, 'Invalid or expired API key', 'INVALID_API_KEY');
  }

  const user = await userRepository.findUnique({
    where: { id: result.userId },
    select: { email: true, isActive: true, isPlatformAdmin: true },
  });

  if (!user || !user.isActive) {
    throw new AppError(401, 'User account disabled', 'ACCOUNT_DISABLED');
  }

  const member = await orgMemberRepository.findUnique({
    where: { orgId_userId: { orgId: result.orgId, userId: result.userId } },
  });

  req.user = {
    userId: result.userId,
    email: user.email,
    orgId: result.orgId,
    orgRole: member?.role,
    isPlatformAdmin: user.isPlatformAdmin,
    isApiKey: true,
    apiKeyScopes: result.scopes,
  };

  next();
}

export function requirePlatformAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user?.isPlatformAdmin) {
    throw new AppError(403, 'Platform admin access required', 'FORBIDDEN');
  }
  next();
}

const SCOPE_MIN_ROLE: Record<string, string> = {
  'servers:read': 'VIEWER',
  'servers:write': 'MEMBER',
  'services:read': 'VIEWER',
  'services:write': 'MEMBER',
  'services:admin': 'ADMIN',
  'settings:read': 'ADMIN',
  'settings:write': 'ADMIN',
};

const ROLE_LEVEL: Record<string, number> = {
  VIEWER: 1,
  MEMBER: 2,
  ADMIN: 3,
  OWNER: 4,
};

/**
 * @knipignore — part of the middleware API surface for upcoming scoped
 * routes; no caller exists yet (knip would flag it as an unused export).
 */
export function requireScope(scope: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.user?.isApiKey) {
      // API keys: check explicit scopes
      if (!req.user.apiKeyScopes || !hasScope(req.user.apiKeyScopes, scope)) {
        throw new AppError(403, `Missing required scope: ${scope}`, 'INSUFFICIENT_SCOPE');
      }
    } else if (req.user?.orgRole) {
      // JWT users: check org role hierarchy
      const minRole = SCOPE_MIN_ROLE[scope];
      if (minRole && (ROLE_LEVEL[req.user.orgRole] || 0) < (ROLE_LEVEL[minRole] || 0)) {
        throw new AppError(403, `Insufficient permissions for: ${scope}`, 'INSUFFICIENT_SCOPE');
      }
    } else {
      // F-P2-011: tokens without org context (and not a scoped API key) must
      // not silently bypass scope checks.
      throw new AppError(403, `Organization context required for: ${scope}`, 'INSUFFICIENT_SCOPE');
    }
    next();
  };
}

/**
 * Router-level scope enforcement for simple CRUD resources.
 * Maps GET -> `${resource}:read`, everything else -> `${resource}:write`.
 * Use after authenticate and before route handlers.
 */
export function requireResourceScope(resource: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const scope = req.method === 'GET' ? `${resource}:read` : `${resource}:write`;
    return requireScope(scope)(req, _res, next);
  };
}

// Paths exempt from the org-level MFA requirement, matched against
// req.originalUrl (which always keeps the full /api/... prefix). req.path is
// stripped by nested router mounts (e.g. /api/auth/me arrives as /me), so
// patterns matched against it — and comparisons like '/api/auth/mfa-verify' —
// never matched, deadlocking MFA enrollment and breaking mfa-verify.
const MFA_EXEMPT_PATHS = [/^\/api\/auth\//, /^\/api\/mfa(\/.*)?$/, /^\/api\/audit\/activity\//];

function requestPath(req: Request): string {
  // originalUrl keeps the full /api/... prefix in production; url/path are
  // fallbacks for unit-test mocks that only set path.
  return (req.originalUrl || req.url || req.path || '').split('?')[0];
}

/**
 * @knipignore — MFA gate for future routes; org-level MFA enforcement is
 * currently handled inside authenticate/assertMfaRequired instead.
 */
export async function requireMfa(req: Request, _res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new AppError(401, 'Unauthorized', 'UNAUTHORIZED');
    }

    // API keys are also subject to organization MFA policy. They are not
    // interactive, but allowing them to bypass MFA when the org requires it
    // creates a trivial bypass for the MFA requirement.
    if (MFA_EXEMPT_PATHS.some((re) => re.test(requestPath(req)))) return next();

    const orgId = req.user.orgId;
    if (!orgId) return next();

    await assertMfaRequired(orgId, req.user.userId, requestPath(req), req.user.mfaVerified);

    next();
  } catch (err) {
    next(err);
  }
}

async function assertMfaRequired(
  orgId: string,
  userId: string,
  path: string,
  mfaVerified?: boolean
) {
  if (MFA_EXEMPT_PATHS.some((re) => re.test(path))) return;

  const [org, mfaCount] = await Promise.all([
    organizationRepository.findUnique({ where: { id: orgId }, select: { requireMfa: true } }),
    mfaMethodRepository.count({ where: { userId, verified: true } }),
  ]);

  if (!org?.requireMfa) return;

  if (mfaCount === 0) {
    throw new AppError(
      403,
      'Multi-factor authentication is required for this organization',
      'MFA_REQUIRED'
    );
  }

  // F-P2a-005: the access token must carry proof that MFA was completed in the
  // current login flow. Tokens without the claim (Keycloak, API keys, legacy
  // sessions) fall back to the presence of a verified MFA method.
  if (mfaVerified === false) {
    throw new AppError(
      403,
      'Multi-factor authentication verification required for this session',
      'MFA_REQUIRED'
    );
  }
}
