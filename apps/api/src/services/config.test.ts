import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: {
    findUnique: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../repositories/systemConfig.js', () => ({
  systemConfigRepository: {
    findUnique: vi.fn(),
    upsert: vi.fn().mockResolvedValue({}),
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    delete: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../repositories/user.js', () => ({
  userRepository: {
    count: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../lib/redis.js', () => ({
  redis: {
    get: vi.fn(),
    setex: vi.fn(),
    del: vi.fn(),
    scan: vi.fn().mockResolvedValue(['0', []]),
  },
}));

import { organizationRepository } from '../repositories/organization.js';
import { redis } from '../lib/redis.js';
import { ConfigService } from './config.js';

describe('ConfigService org settings caching (F-P7-006)', () => {
  const service = new ConfigService();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('caches org settings from the database', async () => {
    (redis.get as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(JSON.stringify({ domain: 'example.com' }));
    (redis.setex as unknown as ReturnType<typeof vi.fn>).mockResolvedValue('OK');
    (organizationRepository.findUnique as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      settings: { domain: 'example.com' },
    });

    const first = await service.getOrgSettings('org-1');
    const second = await service.getOrgSettings('org-1');

    expect(first).toEqual({ domain: 'example.com' });
    expect(second).toEqual({ domain: 'example.com' });
    expect(organizationRepository.findUnique).toHaveBeenCalledTimes(1);
    expect(redis.setex).toHaveBeenCalledTimes(1);
  });

  it('invalidates org settings cache on update', async () => {
    (redis.get as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (organizationRepository.findUnique as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      settings: {},
    });

    await service.setOrgSettings('org-1', { domain: 'example.com' });

    expect(organizationRepository.update).toHaveBeenCalled();
    expect(redis.scan).toHaveBeenCalledWith('0', 'MATCH', 'org:settings:*', 'COUNT', 100);
  });
});
