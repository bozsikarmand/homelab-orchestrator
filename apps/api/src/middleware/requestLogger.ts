import { randomUUID } from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import { Request, Response, NextFunction } from 'express';
import { logger } from '../lib/logger.js';

declare global {
  namespace Express {
    interface Request {
      id?: string;
    }
  }
}

/**
 * Request context: carries the correlation ID through async call chains so
 * that any code running inside an HTTP request can access it without
 * threading req through every helper.
 */
export const reqContext = new AsyncLocalStorage<{ reqId: string }>();

/**
 * Job context: carries the correlation ID from the request that enqueued the
 * job into the worker that processes it. JobLogger reads this when no explicit
 * correlation ID is provided.
 */
export const jobContext = new AsyncLocalStorage<{ correlationId?: string }>();

const SENSITIVE_PARAMS = new Set([
  'token',
  'secret',
  'password',
  'apiKey',
  'refreshToken',
  'access_token',
]);

function sanitizeUrl(url: string): string {
  const qIndex = url.indexOf('?');
  if (qIndex === -1) return url;
  const path = url.substring(0, qIndex);
  const params = new URLSearchParams(url.substring(qIndex + 1));
  for (const key of params.keys()) {
    if (SENSITIVE_PARAMS.has(key)) params.set(key, '***');
  }
  const sanitized = params.toString();
  return sanitized ? `${path}?${sanitized}` : path;
}

let totalRequests = 0;
let totalErrors = 0;
const statusCounts: Record<number, number> = {};
const methodCounts: Record<string, number> = {};
const endpointCounts: Record<string, number> = {};
const recentDurations: number[] = [];
const MAX_RECENT_DURATIONS = 100;

// Prometheus histogram buckets in seconds
const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const durationBucketCounts: Record<string, number> = {};
let durationSumSeconds = 0;
let durationCount = 0;

/**
 * Request logging middleware — emits structured logs and keeps rolling counters.
 * Attaches a correlation ID to every request and returns it in the X-Request-Id header.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const startTime = process.hrtime();
  req.id = (req.id as string) || randomUUID();
  res.setHeader('X-Request-Id', req.id);
  const log = logger.child({ reqId: req.id });

  res.on('finish', () => {
    const diff = process.hrtime(startTime);
    const duration = diff[0] * 1000 + diff[1] / 1000000;
    const roundedDuration = Math.round(duration * 100) / 100;

    totalRequests++;
    if (res.statusCode >= 400) totalErrors++;
    statusCounts[res.statusCode] = (statusCounts[res.statusCode] || 0) + 1;
    methodCounts[req.method] = (methodCounts[req.method] || 0) + 1;

    const normalizedUrl = normalizeUrl(req.originalUrl || req.url);
    endpointCounts[normalizedUrl] = (endpointCounts[normalizedUrl] || 0) + 1;

    recentDurations.push(roundedDuration);
    if (recentDurations.length > MAX_RECENT_DURATIONS) {
      recentDurations.shift();
    }

    const durationSeconds = roundedDuration / 1000;
    durationSumSeconds += durationSeconds;
    durationCount++;
    for (const bucket of DURATION_BUCKETS) {
      if (durationSeconds <= bucket) {
        const key = String(bucket);
        durationBucketCounts[key] = (durationBucketCounts[key] || 0) + 1;
      }
    }
    durationBucketCounts['+Inf'] = (durationBucketCounts['+Inf'] || 0) + 1;

    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    const payload = {
      method: req.method,
      url: sanitizeUrl(req.originalUrl || req.url),
      normalizedUrl,
      status: res.statusCode,
      durationMs: roundedDuration,
      ip: req.ip || req.socket?.remoteAddress || 'unknown',
      userAgent: req.headers['user-agent'],
      userId: (req as any).user?.userId,
    };

    if (level === 'error') {
      log.error(payload, 'request completed');
    } else if (level === 'warn') {
      log.warn(payload, 'request completed');
    } else {
      log.info(payload, 'request completed');
    }
  });

  reqContext.run({ reqId: req.id }, () => next());
}

function normalizeUrl(url: string): string {
  return url
    .split('?')[0]
    .replace(/\/[a-f0-9-]{20,}/gi, '/:id')
    .replace(/\/\d+/g, '/:id');
}

export function getRequestMetrics() {
  const avgDuration =
    recentDurations.length > 0
      ? recentDurations.reduce((acc, duration) => acc + duration, 0) / recentDurations.length
      : 0;

  return {
    total: totalRequests,
    errors: totalErrors,
    errorRate: totalRequests > 0 ? (totalErrors / totalRequests) * 100 : 0,
    avgDurationMs: Math.round(avgDuration * 100) / 100,
    byStatus: { ...statusCounts },
    byMethod: { ...methodCounts },
    topEndpoints: Object.entries(endpointCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([endpoint, count]) => ({ endpoint, count })),
    durationBuckets: { ...durationBucketCounts },
    durationSumSeconds,
    durationCount,
    durationBucketDefs: [...DURATION_BUCKETS],
  };
}

export function resetMetrics() {
  totalRequests = 0;
  totalErrors = 0;
  recentDurations.length = 0;
  durationSumSeconds = 0;
  durationCount = 0;
  Object.keys(statusCounts).forEach((key) => delete statusCounts[Number(key)]);
  Object.keys(methodCounts).forEach((key) => delete methodCounts[key]);
  Object.keys(endpointCounts).forEach((key) => delete endpointCounts[key]);
  Object.keys(durationBucketCounts).forEach((key) => delete durationBucketCounts[key]);
}
