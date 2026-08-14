import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Request, Response, NextFunction } from 'express';

// Mock Redis — factory must not reference outer variables
vi.mock('../lib/redis.js', () => ({
  redis: {
    incr: vi.fn(),
    expire: vi.fn(),
    ttl: vi.fn(),
  },
}));

import { rateLimit } from './rateLimit.js';
import { redis } from '../lib/redis.js';

const mockRedis = redis as unknown as {
  incr: ReturnType<typeof vi.fn>;
  expire: ReturnType<typeof vi.fn>;
  ttl: ReturnType<typeof vi.fn>;
};

describe('rateLimit middleware', () => {
  let mockReq: Partial<Request>;
  let mockRes: Partial<Response>;
  let mockNext: NextFunction;
  let callCount: Record<string, number>;

  beforeEach(() => {
    callCount = {};
    mockRedis.incr.mockImplementation((key: string) => {
      callCount[key] = (callCount[key] || 0) + 1;
      return Promise.resolve(callCount[key]);
    });
    mockRedis.expire.mockResolvedValue(1);
    mockRedis.ttl.mockResolvedValue(60);

    mockReq = {
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' } as any,
    };
    mockRes = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    mockNext = vi.fn();
  });

  it('should allow requests under the limit', async () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 5,
    });

    await limiter(mockReq as Request, mockRes as Response, mockNext);

    expect(mockNext).toHaveBeenCalled();
    expect(mockRes.setHeader).toHaveBeenCalledWith('X-RateLimit-Limit', 5);
    expect(mockRes.setHeader).toHaveBeenCalledWith('X-RateLimit-Remaining', 4);
  });

  it('should block requests over the limit', async () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 2,
    });

    await limiter(mockReq as Request, mockRes as Response, mockNext);
    await limiter(mockReq as Request, mockRes as Response, mockNext);
    await limiter(mockReq as Request, mockRes as Response, mockNext);

    expect(mockRes.status).toHaveBeenCalledWith(429);
    expect(mockRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.any(String),
      })
    );
  });

  it('should use custom key generator', async () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 5,
      keyGenerator: (req) => (req.headers?.['x-api-key'] as string) || 'default',
    });

    const reqWithKey: Partial<Request> = {
      ...mockReq,
      headers: { 'x-api-key': 'test-key' } as any,
    };

    await limiter(reqWithKey as Request, mockRes as Response, mockNext);

    expect(mockNext).toHaveBeenCalled();
  });

  it('should skip when skip function returns true', async () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 1,
      skip: (req) => req.headers?.['x-bypass'] === 'true',
    });

    const reqWithBypass: Partial<Request> = {
      ...mockReq,
      headers: { 'x-bypass': 'true' } as any,
    };

    await limiter(reqWithBypass as Request, mockRes as Response, mockNext);
    await limiter(reqWithBypass as Request, mockRes as Response, mockNext);
    await limiter(reqWithBypass as Request, mockRes as Response, mockNext);

    expect(mockNext).toHaveBeenCalledTimes(3);
    expect(mockRes.status).not.toHaveBeenCalled();
  });

  it('should set Retry-After header when rate limited', async () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 1,
    });

    await limiter(mockReq as Request, mockRes as Response, mockNext);
    await limiter(mockReq as Request, mockRes as Response, mockNext);

    expect(mockRes.setHeader).toHaveBeenCalledWith('Retry-After', expect.any(Number));
  });

  it('should use custom error message', async () => {
    const customMessage = 'Custom rate limit message';
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 1,
      message: customMessage,
    });

    await limiter(mockReq as Request, mockRes as Response, mockNext);
    await limiter(mockReq as Request, mockRes as Response, mockNext);

    expect(mockRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: customMessage,
      })
    );
  });

  it('should return 503 if Redis is unavailable', async () => {
    mockRedis.incr.mockRejectedValue(new Error('Redis connection refused'));

    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 1,
    });

    await limiter(mockReq as Request, mockRes as Response, mockNext);

    expect(mockRes.status).toHaveBeenCalledWith(503);
    expect(mockRes.setHeader).toHaveBeenCalledWith('Retry-After', 60);
  });

  it('should track separate limits per IP', async () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 2,
    });

    const reqA: Partial<Request> = { ...mockReq, ip: '1.2.3.4' };
    const reqB: Partial<Request> = { ...mockReq, ip: '5.6.7.8' };

    await limiter(reqA as Request, mockRes as Response, mockNext);
    await limiter(reqA as Request, mockRes as Response, mockNext);
    await limiter(reqA as Request, mockRes as Response, mockNext);

    // Third request from A is blocked
    expect(mockRes.status).toHaveBeenCalledWith(429);

    mockRes.status = vi.fn().mockReturnThis();
    mockRes.json = vi.fn();

    // First request from B is allowed
    await limiter(reqB as Request, mockRes as Response, mockNext);
    expect(mockNext).toHaveBeenCalled();
    expect(mockRes.status).not.toHaveBeenCalled();
  });
});
