import { vi, describe, it, expect, beforeEach } from 'vitest';

const mockRedisGet = vi.hoisted(() => vi.fn());
const mockRedisSetex = vi.hoisted(() => vi.fn());
const mockRedisDel = vi.hoisted(() => vi.fn());

vi.mock('./redis.js', () => ({
  redis: {
    get: mockRedisGet,
    setex: mockRedisSetex,
    del: mockRedisDel,
  },
}));

import { cacheGet, cacheSet, cacheDel } from './cache.js';

describe('cache helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns parsed JSON from Redis', async () => {
    mockRedisGet.mockResolvedValue(JSON.stringify({ value: 42 }));
    const result = await cacheGet<{ value: number }>('key');
    expect(result).toEqual({ value: 42 });
  });

  it('returns null for missing keys', async () => {
    mockRedisGet.mockResolvedValue(null);
    const result = await cacheGet('key');
    expect(result).toBeNull();
  });

  it('stores JSON with TTL', async () => {
    await cacheSet('key', { value: 42 }, 60);
    expect(mockRedisSetex).toHaveBeenCalledWith('key', 60, JSON.stringify({ value: 42 }));
  });

  it('deletes a key', async () => {
    await cacheDel('key');
    expect(mockRedisDel).toHaveBeenCalledWith('key');
  });
});
