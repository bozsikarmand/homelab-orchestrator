import { apiKeyRepository } from '../repositories/apiKey.js';
import { redis } from '../lib/redis.js';
import crypto from 'crypto';

const KEY_PREFIX = 'ho_live_';

// F-P2-009: use a peppered HMAC instead of raw SHA-256 for API key hashes.
// API_KEY_HASH_SECRET is a bootstrap secret: it must be available at module
// load, so it is sourced from a Docker secret or the SecretsBackend loader,
// never from plaintext .env in production.
const API_KEY_HASH_SECRET = process.env.API_KEY_HASH_SECRET || '';
if (!API_KEY_HASH_SECRET) {
  throw new Error(
    'API_KEY_HASH_SECRET environment variable is required. ' +
      'Provide it via Docker secret at /run/secrets/api_key_hash_secret or via the SecretsBackend loader.'
  );
}

// Brute-force protection: max 5 failed API-key validations per prefix per minute.
const API_KEY_RATE_LIMIT_MAX = 5;
const API_KEY_RATE_LIMIT_WINDOW_SECONDS = 60;

function rateLimitKey(prefix: string): string {
  return `apikey:failed:${prefix}`;
}

// Valid scopes for API keys
export const VALID_SCOPES = [
  'servers:read',
  'servers:write',
  'services:read',
  'services:write',
  'providers:read',
  'providers:write',
  'jobs:read',
  'jobs:write',
  'catalog:read',
  'audit:read',
  'support:read',
  'support:write',
] as const;

export type ApiKeyScope = (typeof VALID_SCOPES)[number];

interface CreateApiKeyResult {
  id: string;
  name: string;
  key: string; // Full key — only returned once at creation time
  keyPrefix: string;
  scopes: string[];
  expiresAt: Date | null;
  createdAt: Date;
}

/**
 * Generate a new API key.
 * The full key is only returned once — store it securely.
 */
export async function createApiKey(
  orgId: string,
  userId: string,
  name: string,
  scopes: string[],
  expiresAt?: Date
): Promise<CreateApiKeyResult> {
  // Validate scopes
  for (const scope of scopes) {
    if (!VALID_SCOPES.includes(scope as ApiKeyScope)) {
      throw new Error(`Invalid scope: ${scope}`);
    }
  }

  // Generate random key
  const rawKey = crypto.randomBytes(32).toString('hex');
  const fullKey = `${KEY_PREFIX}${rawKey}`;

  // Hash for storage
  const keyHash = hashApiKey(fullKey);
  const keyPrefix = fullKey.substring(0, KEY_PREFIX.length + 8); // ho_live_xxxxxxxx

  const apiKey = await apiKeyRepository.create({
    data: {
      orgId,
      userId,
      name,
      keyHash,
      keyPrefix,
      scopes,
      expiresAt: expiresAt || null,
    },
  });

  return {
    id: apiKey.id,
    name: apiKey.name,
    key: fullKey,
    keyPrefix: apiKey.keyPrefix,
    scopes: apiKey.scopes,
    expiresAt: apiKey.expiresAt,
    createdAt: apiKey.createdAt,
  };
}

/**
 * Validate an API key and return the associated user/org info.
 */
export async function validateApiKey(key: string): Promise<{
  userId: string;
  orgId: string;
  scopes: string[];
} | null> {
  if (!key.startsWith(KEY_PREFIX)) return null;

  const keyPrefix = key.substring(0, KEY_PREFIX.length + 8);
  const rateKey = rateLimitKey(keyPrefix);

  const currentFailures = await redis.get(rateKey);
  if (currentFailures && parseInt(currentFailures, 10) >= API_KEY_RATE_LIMIT_MAX) {
    throw new ApiKeyRateLimitError('API key validation rate limit exceeded');
  }

  const keyHash = hashApiKey(key);

  let apiKey = await apiKeyRepository.findUnique({
    where: { keyHash },
  });

  // F-P2-009: transparent migration for keys stored with the legacy SHA-256 hash.
  if (!apiKey) {
    const legacyHash = hashApiKeyLegacy(key);
    apiKey = await apiKeyRepository.findUnique({
      where: { keyHash: legacyHash },
    });
    if (apiKey) {
      await apiKeyRepository.update({
        where: { id: apiKey.id },
        data: { keyHash },
      });
    }
  }

  if (!apiKey) {
    await redis.incr(rateKey);
    await redis.expire(rateKey, API_KEY_RATE_LIMIT_WINDOW_SECONDS);
    return null;
  }

  // Check expiry
  if (apiKey.expiresAt && apiKey.expiresAt < new Date()) {
    await redis.incr(rateKey);
    await redis.expire(rateKey, API_KEY_RATE_LIMIT_WINDOW_SECONDS);
    return null;
  }

  // Clear failures on successful validation
  await redis.del(rateKey);

  // Update last used
  await apiKeyRepository.update({
    where: { id: apiKey.id },
    data: { lastUsedAt: new Date() },
  });

  return {
    userId: apiKey.userId,
    orgId: apiKey.orgId,
    scopes: apiKey.scopes,
  };
}

export class ApiKeyRateLimitError extends Error {}

/**
 * List API keys for an org (without sensitive data).
 */
export async function listApiKeys(orgId: string) {
  return apiKeyRepository.findMany({
    where: { orgId },
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      scopes: true,
      lastUsedAt: true,
      expiresAt: true,
      createdAt: true,
      user: { select: { id: true, email: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
}

/**
 * Delete an API key.
 */
export async function deleteApiKey(keyId: string, orgId: string): Promise<void> {
  const key = await apiKeyRepository.findFirst({
    where: { id: keyId, orgId },
  });

  if (!key) {
    throw new Error('API key not found');
  }

  await apiKeyRepository.delete({ where: { id: keyId } });
}

/**
 * Check if an API key has a specific scope.
 */
export function hasScope(scopes: string[], required: string): boolean {
  // Check exact match
  if (scopes.includes(required)) return true;

  // Check wildcard: "servers:write" covers "servers:read"
  const [resource, action] = required.split(':');
  if (action === 'read' && scopes.includes(`${resource}:write`)) return true;

  return false;
}

function hashApiKey(key: string): string {
  return crypto.createHmac('sha256', API_KEY_HASH_SECRET).update(key).digest('hex');
}

/** Legacy SHA-256 hash used for transparent migration (F-P2-009). */
function hashApiKeyLegacy(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}
