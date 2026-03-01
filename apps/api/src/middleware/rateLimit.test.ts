import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Request, Response, NextFunction } from 'express';
import { rateLimit } from './rateLimit.js';

describe('rateLimit middleware', () => {
  let mockReq: Partial<Request>;
  let mockRes: Partial<Response>;
  let mockNext: NextFunction;

  beforeEach(() => {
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

  it('should allow requests under the limit', () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 5,
    });

    limiter(mockReq as Request, mockRes as Response, mockNext);

    expect(mockNext).toHaveBeenCalled();
    expect(mockRes.setHeader).toHaveBeenCalledWith('X-RateLimit-Limit', 5);
    expect(mockRes.setHeader).toHaveBeenCalledWith('X-RateLimit-Remaining', 4);
  });

  it('should block requests over the limit', () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 2,
    });

    limiter(mockReq as Request, mockRes as Response, mockNext);
    limiter(mockReq as Request, mockRes as Response, mockNext);
    limiter(mockReq as Request, mockRes as Response, mockNext);

    expect(mockRes.status).toHaveBeenCalledWith(429);
    expect(mockRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.any(String),
      }),
    );
  });

  it('should use custom key generator', () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 5,
      keyGenerator: (req) => (req.headers?.['x-api-key'] as string) || 'default',
    });

    const reqWithKey: Partial<Request> = {
      ...mockReq,
      headers: { 'x-api-key': 'test-key' } as any,
    };

    limiter(reqWithKey as Request, mockRes as Response, mockNext);

    expect(mockNext).toHaveBeenCalled();
  });

  it('should skip when skip function returns true', () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 1,
      skip: (req) => req.headers?.['x-bypass'] === 'true',
    });

    const reqWithBypass: Partial<Request> = {
      ...mockReq,
      headers: { 'x-bypass': 'true' } as any,
    };

    limiter(reqWithBypass as Request, mockRes as Response, mockNext);
    limiter(reqWithBypass as Request, mockRes as Response, mockNext);
    limiter(reqWithBypass as Request, mockRes as Response, mockNext);

    expect(mockNext).toHaveBeenCalledTimes(3);
    expect(mockRes.status).not.toHaveBeenCalled();
  });

  it('should set Retry-After header when rate limited', () => {
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 1,
    });

    limiter(mockReq as Request, mockRes as Response, mockNext);
    limiter(mockReq as Request, mockRes as Response, mockNext);

    expect(mockRes.setHeader).toHaveBeenCalledWith('Retry-After', expect.any(Number));
  });

  it('should use custom error message', () => {
    const customMessage = 'Custom rate limit message';
    const limiter = rateLimit({
      windowMs: 60000,
      maxRequests: 1,
      message: customMessage,
    });

    limiter(mockReq as Request, mockRes as Response, mockNext);
    limiter(mockReq as Request, mockRes as Response, mockNext);

    expect(mockRes.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: customMessage,
      }),
    );
  });
});
