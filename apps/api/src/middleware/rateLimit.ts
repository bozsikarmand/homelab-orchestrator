import { Request, Response, NextFunction } from 'express';

interface RateLimitStore {
  [key: string]: {
    count: number;
    resetTime: number;
  };
}

interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  message?: string;
  keyGenerator?: (req: Request) => string;
  skip?: (req: Request) => boolean;
}

const stores: Map<string, RateLimitStore> = new Map();

export function rateLimit(options: RateLimitOptions) {
  const {
    windowMs,
    maxRequests,
    message = 'Too many requests, please try again later',
    keyGenerator = (req) => req.ip || req.socket?.remoteAddress || 'unknown',
    skip = () => false,
  } = options;

  const storeName = `${windowMs}-${maxRequests}`;
  if (!stores.has(storeName)) {
    stores.set(storeName, {});
  }
  const store = stores.get(storeName)!;

  setInterval(() => {
    const now = Date.now();
    for (const key of Object.keys(store)) {
      if (store[key].resetTime < now) {
        delete store[key];
      }
    }
  }, windowMs);

  return (req: Request, res: Response, next: NextFunction) => {
    if (skip(req)) {
      return next();
    }

    const key = keyGenerator(req);
    const now = Date.now();

    if (!store[key] || store[key].resetTime < now) {
      store[key] = { count: 1, resetTime: now + windowMs };
    } else {
      store[key].count++;
    }

    const current = store[key];
    const remaining = Math.max(0, maxRequests - current.count);
    const resetTime = Math.ceil((current.resetTime - now) / 1000);

    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', remaining);
    res.setHeader('X-RateLimit-Reset', resetTime);

    if (current.count > maxRequests) {
      res.setHeader('Retry-After', resetTime);
      return res.status(429).json({ error: message, retryAfter: resetTime });
    }

    next();
  };
}

// 100 requests per minute
export const apiRateLimit = rateLimit({
  windowMs: 60 * 1000,
  maxRequests: 100,
});

// 10 attempts per 15 minutes for auth endpoints (login, register)
// Excludes /mode (public read-only) and /refresh (token renewal)
export const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  message: 'Too many authentication attempts, please try again later',
  skip: (req) => req.path === '/mode' || req.path === '/refresh',
});

// 5 per minute for sensitive operations
export const strictRateLimit = rateLimit({
  windowMs: 60 * 1000,
  maxRequests: 5,
});

// 10 per hour for data exports
export const exportRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  maxRequests: 10,
  message: 'Export rate limit exceeded, please try again later',
});
