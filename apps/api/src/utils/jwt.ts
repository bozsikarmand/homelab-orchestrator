import { logger } from '../lib/logger.js';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

// ============================================================================
// Auth mode: 'bootstrap' (local JWT) or 'keycloak' (OIDC JWKS validation)
// Bootstrap mode is only used before Keycloak is deployed.
// Once Keycloak is configured, all auth goes through Keycloak.
// ============================================================================

// --- Bootstrap mode (local JWT signing) ---
const INSECURE_DEFAULTS = ['change-me-in-production', 'secret', 'jwt-secret', 'changeme'];

/**
 * Estimate Shannon entropy in bits per character. Rejects low-entropy secrets
 * such as repeated characters (e.g. 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa').
 */
function shannonEntropy(value: string): number {
  const len = value.length;
  if (len === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function isJwtSecretSecure(secret: string): boolean {
  if (secret.length < 32) return false;
  if (INSECURE_DEFAULTS.includes(secret.toLowerCase())) return false;
  // F-P2-015: require at least 3.5 bits of entropy per character.
  if (shannonEntropy(secret) < 3.5) return false;
  return true;
}

if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required');
}
if (!isJwtSecretSecure(process.env.JWT_SECRET)) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'JWT_SECRET is insecure — use a high-entropy random string of at least 32 characters in production'
    );
  }
  logger.warn(
    'WARNING: JWT_SECRET is weak — use a high-entropy random string of at least 32 characters'
  );
}
const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '15m';
const REFRESH_TOKEN_EXPIRES_IN = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface JwtPayload {
  userId: string;
  email: string;
  orgId?: string;
  orgRole?: string;
  mfaVerified?: boolean;
}

// --- Bootstrap: local JWT generation (used ONLY before Keycloak is deployed) ---

export function generateAccessToken(payload: JwtPayload): string {
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });
}

export function generateRefreshToken(): string {
  return crypto.randomBytes(64).toString('hex');
}

/** Hash a refresh token for secure DB storage. */
export function hashRefreshToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function verifyBootstrapToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET) as JwtPayload;
}

export function getRefreshTokenExpiry(): Date {
  return new Date(Date.now() + REFRESH_TOKEN_EXPIRES_IN);
}

// --- Keycloak: JWKS-based JWT validation via jose ---

export interface KeycloakTokenPayload {
  sub: string;
  email?: string;
  email_verified?: boolean;
  preferred_username?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  realm_access?: { roles: string[] };
  resource_access?: Record<string, { roles: string[] }>;
  azp?: string; // authorized party (client_id)
  nonce?: string;
  sid?: string; // session ID for backchannel logout
  exp: number;
  iat: number;
  iss: string;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
const discoveryCache = new Map<string, { jwksUri: string; fetchedAt: number }>();
const DISCOVERY_CACHE_TTL = 60 * 60 * 1000; // 1 hour

async function getJwks(issuerUrl: string): Promise<ReturnType<typeof createRemoteJWKSet>> {
  const normalizedIssuer = issuerUrl.replace(/\/$/, '');
  const cached = jwksCache.get(normalizedIssuer);
  if (cached) return cached;

  const now = Date.now();
  let jwksUri = discoveryCache.get(normalizedIssuer)?.jwksUri;
  // The TTL is only reachable when JWKS construction failed after a
  // successful discovery — the jwksCache check above short-circuits
  // every other path, so this looks redundant but is the recovery
  // mechanism: within the TTL we retry construction from the cached
  // jwks_uri without hammering discovery; past it we re-fetch, so a
  // server-side IdP config fix heals without an orchestrator restart.
  if (
    !jwksUri ||
    now - (discoveryCache.get(normalizedIssuer)?.fetchedAt ?? 0) > DISCOVERY_CACHE_TTL
  ) {
    const wellKnown = `${normalizedIssuer}/.well-known/openid-configuration`;
    const res = await fetch(wellKnown);
    if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status}`);
    const metadata = (await res.json()) as { jwks_uri: string };
    jwksUri = metadata.jwks_uri;
    discoveryCache.set(normalizedIssuer, { jwksUri, fetchedAt: now });
  }

  const jwks = createRemoteJWKSet(new URL(jwksUri));
  jwksCache.set(normalizedIssuer, jwks);
  return jwks;
}

/**
 * Verify a Keycloak-issued JWT token using JWKS.
 * Returns the decoded payload with standard OIDC claims.
 */
export async function verifyKeycloakToken(
  token: string,
  issuerUrl: string,
  clientId: string
): Promise<KeycloakTokenPayload> {
  // Normalize: strip trailing slash so users don't need to know whether
  // Keycloak's iss claim has one (it doesn't, but admins often paste with).
  const normalizedIssuer = issuerUrl.replace(/\/$/, '');

  const jwks = await getJwks(normalizedIssuer);
  const { payload } = await jwtVerify(token, jwks, {
    issuer: normalizedIssuer,
    algorithms: ['RS256'],
  });

  // Verify authorized party (azp) — Keycloak sets audience to 'account' by default
  const azp = payload.azp as string | undefined;
  if (!azp) {
    throw new Error('Token missing authorized party (azp) claim');
  }
  if (azp !== clientId) {
    throw new Error(`Token authorized party (azp) mismatch: expected ${clientId}, got ${azp}`);
  }

  return payload as KeycloakTokenPayload;
}

/**
 * Extract a normalized user profile from Keycloak token claims.
 */
export function extractKeycloakProfile(payload: KeycloakTokenPayload): {
  sub: string;
  email: string;
  name: string;
  emailVerified: boolean;
  roles: string[];
} {
  // F-P2-019: do not fall back to preferred_username for email. A verified
  // email claim is required for auto-provisioning; callers must reject empty
  // or unverified emails.
  return {
    sub: payload.sub,
    email: payload.email || '',
    name:
      payload.name ||
      `${payload.given_name || ''} ${payload.family_name || ''}`.trim() ||
      payload.preferred_username ||
      'Unknown',
    emailVerified: payload.email ? (payload.email_verified ?? false) : false,
    roles: payload.realm_access?.roles || [],
  };
}
