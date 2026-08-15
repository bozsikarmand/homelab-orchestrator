import { logger } from '../lib/logger.js';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';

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
  logger.warn('WARNING: JWT_SECRET is weak — use a high-entropy random string of at least 32 characters');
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

// --- Keycloak: JWKS-based JWT validation ---

interface JwksKey {
  kid: string;
  kty: string;
  alg: string;
  use: string;
  n: string;
  e: string;
}

interface KeycloakTokenPayload {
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

// Cache JWKS keys (refreshed every 1 hour or on kid miss)
let jwksCache: { keys: JwksKey[]; fetchedAt: number; issuer: string } | null = null;
const JWKS_CACHE_TTL = 60 * 60 * 1000; // 1 hour

async function fetchJwks(issuerUrl: string): Promise<JwksKey[]> {
  const wellKnown = `${issuerUrl.replace(/\/$/, '')}/.well-known/openid-configuration`;
  const configRes = await fetch(wellKnown);
  if (!configRes.ok) throw new Error(`OIDC discovery failed: ${configRes.status}`);
  const config = (await configRes.json()) as { jwks_uri: string };

  const jwksRes = await fetch(config.jwks_uri);
  if (!jwksRes.ok) throw new Error(`JWKS fetch failed: ${jwksRes.status}`);
  const jwks = (await jwksRes.json()) as { keys: JwksKey[] };
  return jwks.keys;
}

async function getJwksKey(kid: string, issuerUrl: string): Promise<JwksKey> {
  // Return from cache if fresh and kid exists
  if (
    jwksCache &&
    jwksCache.issuer === issuerUrl &&
    Date.now() - jwksCache.fetchedAt < JWKS_CACHE_TTL
  ) {
    const key = jwksCache.keys.find((k) => k.kid === kid);
    if (key) return key;
  }

  // Fetch (or re-fetch on kid miss)
  const keys = await fetchJwks(issuerUrl);
  jwksCache = { keys, fetchedAt: Date.now(), issuer: issuerUrl };
  const key = keys.find((k) => k.kid === kid);
  if (!key) throw new Error(`No matching JWKS key for kid: ${kid}`);
  return key;
}

function jwkToPem(jwk: JwksKey): string {
  // Convert RSA JWK to PEM using Node.js crypto
  const keyObject = crypto.createPublicKey({
    key: {
      kty: jwk.kty,
      n: jwk.n,
      e: jwk.e,
    },
    format: 'jwk',
  });
  return keyObject.export({ type: 'spki', format: 'pem' }) as string;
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
  // Decode header to get kid
  const decoded = jwt.decode(token, { complete: true });
  if (!decoded || typeof decoded === 'string') {
    throw new Error('Invalid JWT format');
  }

  const kid = decoded.header.kid;
  if (!kid) throw new Error('JWT missing kid in header');

  // Normalize: strip trailing slash so users don't need to know whether
  // Keycloak's iss claim has one (it doesn't, but admins often paste with).
  const normalizedIssuer = issuerUrl.replace(/\/$/, '');

  const jwk = await getJwksKey(kid, normalizedIssuer);
  const pem = jwkToPem(jwk);

  const payload = jwt.verify(token, pem, {
    algorithms: ['RS256'],
    issuer: normalizedIssuer,
  }) as KeycloakTokenPayload;

  // Verify authorized party (azp) — Keycloak sets audience to 'account' by default
  if (!payload.azp) {
    throw new Error('Token missing authorized party (azp) claim');
  }
  if (payload.azp !== clientId) {
    throw new Error(
      `Token authorized party (azp) mismatch: expected ${clientId}, got ${payload.azp}`
    );
  }

  return payload;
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
