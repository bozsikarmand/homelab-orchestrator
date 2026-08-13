import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma.js';

export const metricsRouter: Router = Router();

function isPrivateIp(ip: string | undefined): boolean {
  if (!ip) return false;
  // Handle IPv4-mapped IPv6 addresses (::ffff:192.168.x.x)
  const ipv4 = ip.startsWith('::ffff:') ? ip.substring(7) : ip;
  const parts = ipv4.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
    return false;
  }
  const [a, b, c] = parts;
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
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

metricsRouter.get('/', async (req: Request, res: Response) => {
  // Protect metrics with Bearer token or allow from private subnets.
  // If no token is configured, only private-network sources may access /metrics.
  const metricsToken = process.env.METRICS_TOKEN;
  if (metricsToken) {
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;
    if (bearerToken !== metricsToken) {
      res.status(403).send('Forbidden');
      return;
    }
  } else if (!isPrivateIp(req.ip)) {
    res.status(403).send('Forbidden');
    return;
  }
  try {
    const lines: string[] = [];

    // --- Services ---
    const services = await prisma.service.groupBy({
      by: ['status'],
      _count: true,
    });
    lines.push('# HELP homelab_services_total Number of services by status');
    lines.push('# TYPE homelab_services_total gauge');
    for (const s of services) {
      lines.push(`homelab_services_total{status="${s.status}"} ${s._count}`);
    }

    // --- Servers ---
    const serverCount = await prisma.server.count();
    lines.push('# HELP homelab_servers_total Number of registered servers');
    lines.push('# TYPE homelab_servers_total gauge');
    lines.push(`homelab_servers_total ${serverCount}`);

    // --- Jobs ---
    const jobs = await prisma.job.groupBy({
      by: ['status'],
      _count: true,
    });
    lines.push('# HELP homelab_jobs_total Number of jobs by status');
    lines.push('# TYPE homelab_jobs_total gauge');
    for (const j of jobs) {
      lines.push(`homelab_jobs_total{status="${j.status}"} ${j._count}`);
    }

    const activeJobs = await prisma.job.count({
      where: { status: 'RUNNING' },
    });
    lines.push('# HELP homelab_jobs_active Currently running jobs');
    lines.push('# TYPE homelab_jobs_active gauge');
    lines.push(`homelab_jobs_active ${activeJobs}`);

    // --- Backups ---
    const backups = await prisma.backup.groupBy({
      by: ['type', 'status'],
      _count: true,
    }).catch(() => []);
    if (backups.length > 0) {
      lines.push('# HELP homelab_backups_total Number of backups by type and status');
      lines.push('# TYPE homelab_backups_total gauge');
      for (const b of backups) {
        lines.push(`homelab_backups_total{type="${b.type}",status="${b.status}"} ${b._count}`);
      }

      const lastBackup = await prisma.backup.findFirst({
        where: { status: 'COMPLETED' },
        orderBy: { completedAt: 'desc' },
        select: { completedAt: true },
      }).catch(() => null);
      lines.push('# HELP homelab_backup_last_success_timestamp Unix timestamp of last successful backup');
      lines.push('# TYPE homelab_backup_last_success_timestamp gauge');
      lines.push(`homelab_backup_last_success_timestamp ${lastBackup?.completedAt ? Math.floor(lastBackup.completedAt.getTime() / 1000) : 0}`);
    }

    // --- API info ---
    const uptimeSeconds = Math.floor((Date.now() - startTime) / 1000);
    lines.push('# HELP homelab_api_uptime_seconds API uptime in seconds');
    lines.push('# TYPE homelab_api_uptime_seconds counter');
    lines.push(`homelab_api_uptime_seconds ${uptimeSeconds}`);

    lines.push('# HELP homelab_api_info API build information');
    lines.push('# TYPE homelab_api_info gauge');
    lines.push(`homelab_api_info{version="1.0.0",node_version="${process.version}"} 1`);

    // --- Health check status per service/server ---
    const latestHealth = await prisma.healthCheckResult.findMany({
      where: {},
      orderBy: { checkedAt: 'desc' },
      distinct: ['targetType', 'targetId'],
      select: { targetType: true, targetId: true, status: true, checkedAt: true },
    }).catch(() => []);

    if (latestHealth.length > 0) {
      lines.push('# HELP homelab_health_check_status Latest health check status (1=UP, 0=DOWN/DEGRADED)');
      lines.push('# TYPE homelab_health_check_status gauge');
      for (const h of latestHealth) {
        const value = h.status === 'UP' ? 1 : 0;
        lines.push(`homelab_health_check_status{target_type="${h.targetType}",target_id="${h.targetId}"} ${value}`);
      }
    }

    res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(lines.join('\n') + '\n');
  } catch (err) {
    res.status(500).send('# Error generating metrics\n');
  }
});
