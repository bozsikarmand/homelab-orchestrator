import { Request, Response, NextFunction } from 'express';
import { redis } from '../lib/redis.js';

interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  message?: string;
  keyGenerator?: (req: Request) => string;
  skip?: (req: Request) => boolean;
  prefix?: string;
}

export function rateLimit(options: RateLimitOptions) {
  const {
    windowMs,
    maxRequests,
    message = 'Too many requests, please try again later',
    // All requests arrive through the Cloudflare Tunnel → Traefik → web nginx
    // chain, so req.ip is always the web container (shared by every user).
    // Key on the original client: CF-Connecting-IP (set at the edge, nginx
    // forwards it by default), falling back to the first X-Forwarded-For hop.
    keyGenerator = (req) =>
      (typeof req.headers?.['cf-connecting-ip'] === 'string' && req.headers['cf-connecting-ip']) ||
      (typeof req.headers?.['x-forwarded-for'] === 'string' &&
        req.headers['x-forwarded-for'].split(',')[0]?.trim()) ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown',
    skip = () => false,
    prefix = 'rl',
  } = options;

  const windowSec = Math.ceil(windowMs / 1000);

  return async (req: Request, res: Response, next: NextFunction) => {
    if (skip(req)) {
      return next();
    }

    const clientKey = keyGenerator(req);
    const redisKey = `${prefix}:${windowMs}:${maxRequests}:${clientKey}`;

    try {
      const count = await redis.incr(redisKey);

      // Set expiry on first request in window
      if (count === 1) {
        await redis.expire(redisKey, windowSec);
      }

      const ttl = await redis.ttl(redisKey);
      const remaining = Math.max(0, maxRequests - count);

      res.setHeader('X-RateLimit-Limit', maxRequests);
      res.setHeader('X-RateLimit-Remaining', remaining);
      res.setHeader('X-RateLimit-Reset', ttl > 0 ? ttl : windowSec);

      if (count > maxRequests) {
        res.setHeader('Retry-After', ttl > 0 ? ttl : windowSec);
        return res.status(429).json({ error: message, retryAfter: ttl > 0 ? ttl : windowSec });
      }

      next();
    } catch {
      // Redis unavailable — deny requests rather than allowing unlimited access
      res.setHeader('Retry-After', windowSec);
      return res
        .status(503)
        .json({ error: 'Service temporarily unavailable', retryAfter: windowSec });
    }
  };
}

// 300 requests per minute. The orchestrator UI polls services,
// monitoring, and traefik config every few seconds, plus the bluemap
// iframe (when open) bursts dozens of tile and live-state requests on
// every viewport change. 100/min was too tight for normal use.
//
// The bluemap reverse-proxy path is also skipped entirely: a single
// iframe load fetches 50+ tile PNGs, and these are not user-initiated
// API calls in the abuse sense — the upstream (bluemap webserver) is
// the real backpressure.
export const apiRateLimit = rateLimit({
  windowMs: 60 * 1000,
  maxRequests: 300,
  skip: (req) => req.path.includes('/bluemap'),
  prefix: 'rl:api',
});

// 10 attempts per 15 minutes for auth endpoints (login, register)
// Excludes /mode (public read-only) and /refresh (token renewal)
export const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
  message: 'Too many authentication attempts, please try again later',
  skip: (req) =>
    req.path === '/mode' || req.path === '/refresh' || req.path === '/me' || req.path === '/logout',
  prefix: 'rl:auth',
});

// 5 per 15 minutes for token exchange (stricter than auth)
export const exchangeRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  maxRequests: 5,
  message: 'Too many token exchange attempts, please try again later',
  prefix: 'rl:exchange',
});

// 5 per minute for sensitive operations
export const strictRateLimit = rateLimit({
  windowMs: 60 * 1000,
  maxRequests: 5,
  prefix: 'rl:strict',
});

// 10 per hour for data exports
export const exportRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  maxRequests: 10,
  message: 'Export rate limit exceeded, please try again later',
  prefix: 'rl:export',
});
