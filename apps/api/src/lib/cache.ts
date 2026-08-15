import { redis } from './redis.js';

const DEFAULT_TTL_SECONDS = 30;

export async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    const value = await redis.get(key);
    if (!value) return null;
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export async function cacheSet(
  key: string,
  value: unknown,
  ttlSeconds = DEFAULT_TTL_SECONDS
): Promise<void> {
  await redis.setex(key, ttlSeconds, JSON.stringify(value));
}

export async function cacheDel(key: string): Promise<void> {
  await redis.del(key);
}

export interface CacheAsideOptions {
  ttlSeconds?: number;
  tags?: string[];
}

/**
 * Cache-aside helper: fetch from Redis, fall back to the loader, and store the
 * result. Errors from Redis are treated as cache misses so the request can still
 * be served from the primary source.
 */
export async function cacheAside<T>(
  key: string,
  loader: () => Promise<T>,
  options: CacheAsideOptions = {}
): Promise<T> {
  const { ttlSeconds = DEFAULT_TTL_SECONDS } = options;
  const cached = await cacheGet<T>(key);
  if (cached !== null) {
    return cached;
  }
  const value = await loader();
  await cacheSet(key, value, ttlSeconds);
  return value;
}

/**
 * Invalidate cache keys matching a pattern (Redis SCAN). Use sparingly on
 * production clusters with large keyspaces.
 */
export async function cacheInvalidate(pattern: string): Promise<number> {
  try {
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [nextCursor, matchedKeys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = nextCursor;
      keys.push(...matchedKeys);
    } while (cursor !== '0');

    if (keys.length > 0) {
      await redis.del(...keys);
    }
    return keys.length;
  } catch {
    return 0;
  }
}

/**
 * Invalidate cache entries that share a tag prefix. Tags are stored as
 * colon-separated prefixes in the key, e.g. `tag:value:rest`.
 */
export async function cacheInvalidateTag(tag: string): Promise<number> {
  return cacheInvalidate(`${tag}:*`);
}
