import { Request, Response, NextFunction } from 'express';

const SENSITIVE_PARAMS = new Set(['token', 'secret', 'password', 'apiKey', 'refreshToken', 'access_token']);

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

/**
 * Request logging middleware — emits structured logs and keeps rolling counters.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const startTime = process.hrtime();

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

    const statusColor = res.statusCode >= 500 ? '\x1b[31m' : res.statusCode >= 400 ? '\x1b[33m' : '\x1b[32m';
    console.log(
      JSON.stringify({
        level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
        method: req.method,
        url: sanitizeUrl(req.originalUrl || req.url),
        status: res.statusCode,
        durationMs: roundedDuration,
        ip: req.ip || req.socket?.remoteAddress || 'unknown',
        userAgent: req.headers['user-agent'],
        userId: (req as any).user?.userId,
      }),
    );
    console.log(
      `${statusColor}${req.method}\x1b[0m ${req.originalUrl} ${statusColor}${res.statusCode}\x1b[0m ${duration.toFixed(2)}ms`,
    );
  });

  next();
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
  };
}

export function resetMetrics() {
  totalRequests = 0;
  totalErrors = 0;
  recentDurations.length = 0;
  Object.keys(statusCounts).forEach((key) => delete statusCounts[Number(key)]);
  Object.keys(methodCounts).forEach((key) => delete methodCounts[key]);
  Object.keys(endpointCounts).forEach((key) => delete endpointCounts[key]);
}
