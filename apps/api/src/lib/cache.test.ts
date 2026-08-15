import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('./redis.js', () => ({
  redis: {
    get: vi.fn(),
    setex: vi.fn(),
    del: vi.fn(),
    scan: vi.fn(),
  },
}));

import { redis } from './redis.js';
import { cacheAside, cacheInvalidateTag } from './cache.js';

describe('cache helpers (F-P7-006)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('cacheAside calls the loader and stores the value when missing', async () => {
    (redis.get as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (redis.setex as unknown as ReturnType<typeof vi.fn>).mockResolvedValue('OK');

    const loader = vi.fn().mockResolvedValue({ name: 'test' });
    const result = await cacheAside('key:1', loader, { ttlSeconds: 120 });

    expect(loader).toHaveBeenCalledTimes(1);
    expect(redis.setex).toHaveBeenCalledWith('key:1', 120, JSON.stringify({ name: 'test' }));
    expect(result).toEqual({ name: 'test' });
  });

  it('cacheAside returns cached value without calling loader', async () => {
    (redis.get as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
      JSON.stringify({ cached: true })
    );

    const loader = vi.fn();
    const result = await cacheAside('key:1', loader);

    expect(loader).not.toHaveBeenCalled();
    expect(result).toEqual({ cached: true });
  });

  it('cacheInvalidateTag scans and deletes matching keys', async () => {
    (redis.scan as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(['2', ['org:settings:1', 'org:settings:2']])
      .mockResolvedValueOnce(['0', []]);
    (redis.del as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(2);

    const removed = await cacheInvalidateTag('org:settings');

    expect(removed).toBe(2);
    expect(redis.del).toHaveBeenCalledWith('org:settings:1', 'org:settings:2');
  });
});
