import { backupRepository } from '../repositories/backup.js';
import { healthCheckResultRepository } from '../repositories/healthCheckResult.js';
import { jobRepository } from '../repositories/job.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { Router, Request, Response, NextFunction } from 'express';
import { getRequestMetrics } from '../middleware/requestLogger.js';
import crypto from 'crypto';
import { authenticate } from '../middleware/auth.js';

export const metricsRouter: Router = Router();

/**
 * Metrics authentication.
 *
 * - If METRICS_TOKEN is configured, the request must present it as a Bearer token.
 * - Otherwise, normal authentication is required (API key or session cookie)
 *   so /metrics is never publicly accessible.
 */
function timingSafeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function metricsAuth(req: Request, res: Response, next: NextFunction): void {
  const metricsToken = process.env.METRICS_TOKEN;
  if (metricsToken) {
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : '';
    if (!timingSafeCompare(bearerToken, metricsToken)) {
      res.status(403).send('Forbidden');
      return;
    }
    next();
    return;
  }

  authenticate(req, res, next);
}

/**
 * Prometheus-compatible /metrics endpoint.
 *
 * Exposes:
 * - homelab_services_total{status} — count of services by status
 * - homelab_servers_total — count of registered servers
 * - homelab_jobs_total{status} — count of jobs by status
 * - homelab_jobs_active — currently running jobs
 * - homelab_backups_total{type,status} — backups by type and status
 * - homelab_backup_last_success_timestamp — unix timestamp of last successful backup
 * - homelab_api_uptime_seconds — API uptime
 * - homelab_api_info{version,node_version} — build info gauge
 */

const startTime = Date.now();
const METRICS_CACHE_TTL_MS = Number(process.env.METRICS_CACHE_TTL_MS) || 15_000;

let cachedMetrics: { body: string; expiresAt: number } | null = null;

export function clearMetricsCache(): void {
  cachedMetrics = null;
}

metricsRouter.get('/', metricsAuth, async (_req: Request, res: Response) => {
  try {
    const now = Date.now();
    if (cachedMetrics && cachedMetrics.expiresAt > now) {
      res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      res.send(cachedMetrics.body);
      return;
    }

    const lines: string[] = [];

    // --- Services ---
    const services = await serviceRepository.groupBy({
      by: ['status'],
      _count: true,
    });
    lines.push('# HELP homelab_services_total Number of services by status');
    lines.push('# TYPE homelab_services_total gauge');
    for (const s of services) {
      lines.push(`homelab_services_total{status="${s.status}"} ${s._count}`);
    }

    // --- Servers ---
    const serverCount = await serverRepository.count();
    lines.push('# HELP homelab_servers_total Number of registered servers');
    lines.push('# TYPE homelab_servers_total gauge');
    lines.push(`homelab_servers_total ${serverCount}`);

    // --- Jobs ---
    const jobs = await jobRepository.groupBy({
      by: ['status'],
      _count: true,
    });
    lines.push('# HELP homelab_jobs_total Number of jobs by status');
    lines.push('# TYPE homelab_jobs_total gauge');
    for (const j of jobs) {
      lines.push(`homelab_jobs_total{status="${j.status}"} ${j._count}`);
    }

    const activeJobs = await jobRepository.count({
      where: { status: 'RUNNING' },
    });
    lines.push('# HELP homelab_jobs_active Currently running jobs');
    lines.push('# TYPE homelab_jobs_active gauge');
    lines.push(`homelab_jobs_active ${activeJobs}`);

    // --- Backups ---
    const backups = await backupRepository
      .groupBy({
        by: ['type', 'status'],
        _count: true,
      })
      .catch(() => []);
    if (backups.length > 0) {
      lines.push('# HELP homelab_backups_total Number of backups by type and status');
      lines.push('# TYPE homelab_backups_total gauge');
      for (const b of backups) {
        lines.push(`homelab_backups_total{type="${b.type}",status="${b.status}"} ${b._count}`);
      }

      const lastBackup = await backupRepository
        .findFirst({
          where: { status: 'COMPLETED' },
          orderBy: { completedAt: 'desc' },
          select: { completedAt: true },
        })
        .catch(() => null);
      lines.push(
        '# HELP homelab_backup_last_success_timestamp Unix timestamp of last successful backup'
      );
      lines.push('# TYPE homelab_backup_last_success_timestamp gauge');
      lines.push(
        `homelab_backup_last_success_timestamp ${lastBackup?.completedAt ? Math.floor(lastBackup.completedAt.getTime() / 1000) : 0}`
      );
    }

    // --- HTTP request metrics (F-P6-006) ---
    const requestMetrics = getRequestMetrics();
    lines.push('# HELP homelab_http_requests_total Total HTTP requests');
    lines.push('# TYPE homelab_http_requests_total counter');
    for (const [method, count] of Object.entries(requestMetrics.byMethod)) {
      lines.push(`homelab_http_requests_total{method="${method}"} ${count}`);
    }

    lines.push('# HELP homelab_http_request_duration_seconds HTTP request duration');
    lines.push('# TYPE homelab_http_request_duration_seconds histogram');
    for (const bucket of requestMetrics.durationBucketDefs) {
      const count = requestMetrics.durationBuckets[String(bucket)] || 0;
      lines.push(`homelab_http_request_duration_seconds_bucket{le="${bucket}"} ${count}`);
    }
    lines.push(
      `homelab_http_request_duration_seconds_bucket{le="+Inf"} ${requestMetrics.durationBuckets['+Inf'] || 0}`
    );
    lines.push(`homelab_http_request_duration_seconds_sum ${requestMetrics.durationSumSeconds}`);
    lines.push(`homelab_http_request_duration_seconds_count ${requestMetrics.durationCount}`);

    // --- API info ---
    const uptimeSeconds = Math.floor((Date.now() - startTime) / 1000);
    lines.push('# HELP homelab_api_uptime_seconds API uptime in seconds');
    lines.push('# TYPE homelab_api_uptime_seconds counter');
    lines.push(`homelab_api_uptime_seconds ${uptimeSeconds}`);

    lines.push('# HELP homelab_api_info API build information');
    lines.push('# TYPE homelab_api_info gauge');
    lines.push(`homelab_api_info{version="1.0.0",node_version="${process.version}"} 1`);

    // --- Health check status per service/server ---
    const latestHealth = await healthCheckResultRepository
      .findMany({
        where: {},
        orderBy: { checkedAt: 'desc' },
        distinct: ['targetType', 'targetId'],
        select: { targetType: true, targetId: true, status: true, checkedAt: true },
      })
      .catch(() => []);

    if (latestHealth.length > 0) {
      lines.push(
        '# HELP homelab_health_check_status Latest health check status (1=UP, 0=DOWN/DEGRADED)'
      );
      lines.push('# TYPE homelab_health_check_status gauge');
      for (const h of latestHealth) {
        const value = h.status === 'UP' ? 1 : 0;
        lines.push(
          `homelab_health_check_status{target_type="${h.targetType}",target_id="${h.targetId}"} ${value}`
        );
      }
    }

    const body = lines.join('\n') + '\n';
    cachedMetrics = { body, expiresAt: Date.now() + METRICS_CACHE_TTL_MS };

    res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(body);
  } catch (_err) {
    res.status(500).send('# Error generating metrics\n');
  }
});
