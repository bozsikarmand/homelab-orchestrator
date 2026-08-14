import { vi, describe, it, expect, beforeEach } from 'vitest';

const mockRedisGet = vi.hoisted(() => vi.fn());
const mockRedisIncr = vi.hoisted(() => vi.fn());
const mockRedisExpire = vi.hoisted(() => vi.fn());
const mockRedisDel = vi.hoisted(() => vi.fn());

vi.mock('../lib/redis.js', () => ({
  redis: {
    get: mockRedisGet,
    incr: mockRedisIncr,
    expire: mockRedisExpire,
    del: mockRedisDel,
  },
}));

vi.mock('../repositories/apiKey.js', () => ({
  apiKeyRepository: {
    findUnique: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
  },
}));

import { apiKeyRepository } from '../repositories/apiKey.js';
import { validateApiKey, ApiKeyRateLimitError } from './api-keys.js';

const mockApiKeyRepo = apiKeyRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
};

describe('validateApiKey', () => {
  const validKey = 'ho_live_1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcd';

  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisGet.mockResolvedValue(null);
    mockRedisIncr.mockResolvedValue(1);
    mockRedisExpire.mockResolvedValue(1);
    mockRedisDel.mockResolvedValue(1);
  });

  it('returns key metadata for a valid key', async () => {
    mockApiKeyRepo.findUnique.mockResolvedValue({
      id: 'key-1',
      userId: 'user-1',
      orgId: 'org-1',
      scopes: ['servers:read'],
      expiresAt: null,
    });

    const result = await validateApiKey(validKey);

    expect(result).toEqual({ userId: 'user-1', orgId: 'org-1', scopes: ['servers:read'] });
    expect(mockRedisDel).toHaveBeenCalled();
    expect(mockApiKeyRepo.update).toHaveBeenCalled();
  });

  it('returns null and increments failure counter for an invalid key', async () => {
    mockApiKeyRepo.findUnique.mockResolvedValue(null);

    const result = await validateApiKey(validKey);

    expect(result).toBeNull();
    expect(mockRedisIncr).toHaveBeenCalled();
    expect(mockRedisExpire).toHaveBeenCalled();
  });

  it('throws rate limit error after too many failures', async () => {
    mockRedisGet.mockResolvedValue('5');

    await expect(validateApiKey(validKey)).rejects.toBeInstanceOf(ApiKeyRateLimitError);
    expect(mockApiKeyRepo.findUnique).not.toHaveBeenCalled();
  });
});
