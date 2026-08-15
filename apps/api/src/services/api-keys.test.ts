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
    create: vi.fn().mockResolvedValue({}),
  },
}));

import { apiKeyRepository } from '../repositories/apiKey.js';
import { validateApiKey, createApiKey, ApiKeyRateLimitError } from './api-keys.js';
import crypto from 'crypto';

const mockApiKeyRepo = apiKeyRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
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

  it('stores keys with a peppered HMAC hash (F-P2-009)', async () => {
    const secret = process.env.API_KEY_HASH_SECRET || process.env.CONFIG_ENCRYPTION_KEY || '';
    mockApiKeyRepo.findUnique.mockResolvedValue(null);

    const { key } = await createApiKey('org-1', 'user-1', 'test-key', ['servers:read']);

    const expectedHash = crypto.createHmac('sha256', secret).update(key).digest('hex');
    expect(mockApiKeyRepo.findUnique).not.toHaveBeenCalled();
    expect(apiKeyRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ keyHash: expectedHash }),
      })
    );
  });

  it('migrates a legacy SHA-256 key hash on validation (F-P2-009)', async () => {
    const legacyHash = crypto.createHash('sha256').update(validKey).digest('hex');
    mockApiKeyRepo.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'legacy-key-1',
        userId: 'user-1',
        orgId: 'org-1',
        scopes: ['servers:read'],
        expiresAt: null,
      });

    const result = await validateApiKey(validKey);

    expect(result).toEqual({ userId: 'user-1', orgId: 'org-1', scopes: ['servers:read'] });
    expect(mockApiKeyRepo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'legacy-key-1' },
        data: expect.objectContaining({ keyHash: expect.any(String) }),
      })
    );
  });
});
