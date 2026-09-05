import { alertRepository } from '../repositories/alert.js';
import { alertRuleRepository } from '../repositories/alertRule.js';
import { ctLogMonitorRepository } from '../repositories/ctLogMonitor.js';
import { firewallRuleRepository } from '../repositories/firewallRule.js';
import { healthCheckResultRepository } from '../repositories/healthCheckResult.js';
import { incidentRepository } from '../repositories/incident.js';
import { jobRepository } from '../repositories/job.js';
import { maintenanceWindowRepository } from '../repositories/maintenanceWindow.js';
import { organizationRepository } from '../repositories/organization.js';
import { securityScanRepository } from '../repositories/securityScan.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { Router } from 'express';
import { z } from 'zod';
import tls from 'tls';
import { authenticate, requirePlatformAdmin } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { prisma } from '../lib/prisma.js';
import { jobQueue } from '../lib/queue.js';
import { auditRequest } from '../services/audit.js';
import { getConfigService } from '../services/config.js';
import { MonitorService } from '../services/monitor.js';

export const monitoringRouter: Router = Router();

monitoringRouter.use(authenticate);
// TODO: Monitoring data is currently global (no orgId on HealthCheckResult/Alert models).
// Add orgId to these models and replace requirePlatformAdmin with requireOrg('VIEWER')
// to allow org-scoped monitoring access.
monitoringRouter.use(requirePlatformAdmin);

// Current health status (latest per target)
monitoringRouter.get('/health', async (_req, res, next) => {
  try {
    // Get latest health check per target. targetName is part of the key
    // because one service can have several probe variants (plain probe,
    // "X (deep)" APEX checks, "X (alert-log)" ORA- error count).
    const results = await prisma.$queryRaw<any[]>`
      SELECT DISTINCT ON ("targetType", "targetId", "targetName")
        id, "targetType", "targetId", "targetName", status, "latencyMs", "statusCode", error, metadata, "checkedAt"
      FROM health_check_results
      ORDER BY "targetType", "targetId", "targetName", "checkedAt" DESC
    `;
    res.json({ health: results });
  } catch (err) {
    next(err);
  }
});

// Health history for a specific target
monitoringRouter.get('/health/:targetType/:targetId', async (req, res, next) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 100, 1000);
    const results = await healthCheckResultRepository.findMany({
      where: {
        targetType: req.params.targetType as any,
        targetId: req.params.targetId as string,
      },
      orderBy: { checkedAt: 'desc' },
      take: limit,
    });
    res.json({ history: results });
  } catch (err) {
    next(err);
  }
});

// Server resource usage history (CPU / memory / disk)
monitoringRouter.get('/resources', async (req, res, next) => {
  try {
    const hours = Math.min(Number(req.query.hours) || 24, 720);
    const since = new Date(Date.now() - hours * 60 * 60 * 1000);

    const results = await healthCheckResultRepository.findMany({
      where: {
        targetType: 'SERVER',
        checkedAt: { gte: since },
      },
      orderBy: { checkedAt: 'asc' },
      // Bounded: dense polling over 720h produced unbounded result sets.
      // ~2 rows/min/server still yields a smooth chart.
      take: 2000,
      select: { targetId: true, targetName: true, metadata: true, checkedAt: true },
    });

    const series: Record<
      string,
      { name: string; data: { time: string; cpu: number; memory: number; disk: number }[] }
    > = {};
    for (const r of results) {
      const meta = r.metadata as Record<string, number> | null;
      if (!meta || !r.targetId) continue;
      if (!series[r.targetId]) series[r.targetId] = { name: r.targetName, data: [] };
      series[r.targetId].data.push({
        time: r.checkedAt.toISOString(),
        cpu: Math.round((meta.cpuUsage ?? 0) * 1000) / 10,
        memory: Math.round((meta.memoryUsage ?? 0) * 1000) / 10,
        disk: Math.round((meta.diskUsage ?? 0) * 1000) / 10,
      });
    }

    res.json({ hours, servers: series });
  } catch (err) {
    next(err);
  }
});

// SSL certificate expiry for public service endpoints
monitoringRouter.get('/ssl', async (_req, res, next) => {
  try {
    // Organization.domain was removed from the schema; the base domain now
    // lives in per-org settings (fallback: TRAEFIK_DOMAIN).
    const configService = getConfigService();
    const orgs = await organizationRepository.findMany({ select: { id: true } });
    const services = await serviceRepository.findMany({
      where: { status: 'RUNNING' },
      select: { id: true, name: true, catalogSlug: true, config: true, orgId: true },
    });

    const domainByOrg = new Map(
      await Promise.all(
        orgs.map(async (o) => [o.id, await configService.getOrgDomain(o.id)] as const)
      )
    );

    const checkCert = (
      host: string
    ): Promise<{
      host: string;
      expiresAt: string | null;
      days: number | null;
      issuer: string | null;
      error: string | null;
    }> => {
      return new Promise((resolve) => {
        const socket = tls.connect({ host, port: 443, servername: host, timeout: 5000 }, () => {
          const cert = socket.getPeerCertificate(true);
          socket.end();
          if (!cert || !cert.valid_to) {
            return resolve({
              host,
              expiresAt: null,
              days: null,
              issuer: null,
              error: 'No certificate',
            });
          }
          const expiresAt = new Date(cert.valid_to);
          const days = Math.floor((expiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
          const issuer = (cert.issuer?.O || cert.issuer?.CN || null) as string | null;
          resolve({ host, expiresAt: expiresAt.toISOString(), days, issuer, error: null });
        });
        socket.on('error', (err) =>
          resolve({ host, expiresAt: null, days: null, issuer: null, error: err.message })
        );
        socket.on('timeout', () => {
          socket.destroy();
          resolve({ host, expiresAt: null, days: null, issuer: null, error: 'Timeout' });
        });
      });
    };

    const checks = [];
    for (const service of services) {
      const config = service.config as Record<string, unknown> | null;
      const customHostname = config?.hostname as string | undefined;
      const domain = domainByOrg.get(service.orgId);
      const host = customHostname?.includes('.')
        ? customHostname
        : customHostname
          ? `${customHostname}.${domain}`
          : `${service.catalogSlug}.${domain}`;
      if (!host || !host.includes('.')) continue;
      checks.push(
        checkCert(host).then((cert) => ({
          serviceId: service.id,
          serviceName: service.name,
          ...cert,
        }))
      );
    }

    const results = await Promise.all(checks);
    res.json({ checks: results });
  } catch (err) {
    next(err);
  }
});

// List recent security scans for org
monitoringRouter.get('/security-scans/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const scans = await securityScanRepository.findMany({
      where: { orgId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: { service: { select: { id: true, name: true } } },
    });
    res.json({ scans });
  } catch (err) {
    next(err);
  }
});

// Trigger a security scan for a service or repo
monitoringRouter.post('/security-scan', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const body = z
      .object({
        orgId: z.string(),
        serviceId: z.string().optional(),
        target: z.string().optional(),
      })
      .parse(req.body);

    const job = await jobRepository.create({
      data: {
        orgId: body.orgId,
        type: 'SECURITY_SCAN',
        serviceId: body.serviceId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('security-scan', {
      jobId: job.id,
      orgId: body.orgId,
      serviceId: body.serviceId,
      target: body.target,
    });

    await auditRequest(req, {
      action: 'JOB_CREATED',
      resource: 'job',
      resourceId: job.id,
      details: { type: 'SECURITY_SCAN', serviceId: body.serviceId },
    });

    res.json({ success: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// Summary for dashboard widget
monitoringRouter.get('/summary', async (_req, res, next) => {
  try {
    // Latest per target
    const latest = await prisma.$queryRaw<any[]>`
      SELECT DISTINCT ON ("targetType", "targetId")
        "targetType", "targetId", "targetName", status, metadata, "checkedAt"
      FROM health_check_results
      ORDER BY "targetType", "targetId", "checkedAt" DESC
    `;

    const services = latest.filter((r) => r.targetType === 'SERVICE');
    const servers = latest.filter((r) => r.targetType === 'SERVER');
    const queue = latest.find((r) => r.targetType === 'QUEUE');
    const backups = latest.filter((r) => r.targetType === 'BACKUP');
    const certs = latest.filter((r) => r.targetType === 'CERTIFICATE');

    const firingAlerts = await alertRepository.count({ where: { status: 'FIRING' } });
    const acknowledgedAlerts = await alertRepository.count({ where: { status: 'ACKNOWLEDGED' } });

    const hasDown = latest.some((r) => r.status === 'DOWN');
    const hasDegraded = latest.some((r) => r.status === 'DEGRADED');

    res.json({
      overall: hasDown ? 'UNHEALTHY' : hasDegraded ? 'DEGRADED' : 'HEALTHY',
      services: {
        total: services.length,
        up: services.filter((s) => s.status === 'UP').length,
        down: services.filter((s) => s.status === 'DOWN').length,
        degraded: services.filter((s) => s.status === 'DEGRADED').length,
      },
      servers: {
        total: servers.length,
        avgCpu: servers.length
          ? servers.reduce((a, s) => a + (s.metadata?.cpuUsage ?? 0), 0) / servers.length
          : 0,
        avgMemory: servers.length
          ? servers.reduce((a, s) => a + (s.metadata?.memoryUsage ?? 0), 0) / servers.length
          : 0,
        avgDisk: servers.length
          ? servers.reduce((a, s) => a + (s.metadata?.diskUsage ?? 0), 0) / servers.length
          : 0,
      },
      queue: queue?.metadata ?? { waiting: 0, active: 0, failed: 0, depth: 0 },
      backups: Object.fromEntries(backups.map((b) => [b.targetId, b.metadata])),
      certificates: certs.map((c) => ({ name: c.targetName, ...c.metadata })),
      alerts: { firing: firingAlerts, acknowledged: acknowledgedAlerts },
      lastCheck: latest.length ? latest[0].checkedAt : null,
    });
  } catch (err) {
    next(err);
  }
});

// --- Alerts ---

monitoringRouter.get('/alerts', async (req, res, next) => {
  try {
    const status = req.query.status as string | undefined;
    const where: Record<string, unknown> = {};
    if (status) where.status = status;

    const alerts = await alertRepository.findMany({
      where,
      orderBy: { firedAt: 'desc' },
      take: 100,
      include: { rule: { select: { name: true, targetType: true, metric: true } } },
    });
    res.json({ alerts });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.post('/alerts/:id/acknowledge', requirePlatformAdmin, async (req, res, next) => {
  try {
    const alert = await alertRepository.update({
      where: { id: req.params.id as string },
      data: {
        status: 'ACKNOWLEDGED',
        acknowledgedAt: new Date(),
        acknowledgedBy: req.user!.userId,
      },
    });
    res.json({ alert });
  } catch (err) {
    next(err);
  }
});

// --- Alert Rules ---

monitoringRouter.get('/rules', requirePlatformAdmin, async (_req, res, next) => {
  try {
    const rules = await alertRuleRepository.findMany({ orderBy: { name: 'asc' } });
    res.json({ rules });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.put('/rules/:id', requirePlatformAdmin, async (req, res, next) => {
  try {
    const body = z
      .object({
        enabled: z.boolean().optional(),
        threshold: z.number().optional(),
        cooldownMinutes: z.number().int().min(1).optional(),
        channels: z.array(z.string()).optional(),
      })
      .parse(req.body);

    const rule = await alertRuleRepository.update({
      where: { id: req.params.id as string },
      data: body,
    });
    res.json({ rule });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.post('/rules', requirePlatformAdmin, async (req, res, next) => {
  try {
    const body = z
      .object({
        name: z.string().min(1).max(100),
        targetType: z.enum(['SERVER', 'SERVICE', 'QUEUE', 'BACKUP']),
        targetId: z.string().optional(),
        metric: z.string().min(1),
        operator: z.enum(['GT', 'LT', 'EQ', 'NEQ']),
        threshold: z.number(),
        severity: z.enum(['CRITICAL', 'WARNING', 'INFO']),
        cooldownMinutes: z.number().int().min(1).default(60),
        channels: z.array(z.string()).default(['in_app']),
      })
      .parse(req.body);

    const rule = await alertRuleRepository.create({ data: body });
    res.status(201).json({ rule });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.delete('/rules/:id', requirePlatformAdmin, async (req, res, next) => {
  try {
    await alertRuleRepository.delete({ where: { id: req.params.id as string } });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// --- Maintenance windows ---

monitoringRouter.get(
  '/maintenance-windows/:orgId',
  requireOrg('VIEWER'),
  async (req, res, next) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;
      const windows = await maintenanceWindowRepository.findMany({
        where: { orgId },
        orderBy: { startsAt: 'asc' },
      });
      res.json({ windows });
    } catch (err) {
      next(err);
    }
  }
);

monitoringRouter.post(
  '/maintenance-windows/:orgId',
  requireOrg('ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;
      const body = z
        .object({
          name: z.string().min(1),
          startsAt: z.string().datetime(),
          endsAt: z.string().datetime(),
          recurring: z.boolean().default(false),
        })
        .parse(req.body);

      const window = await maintenanceWindowRepository.create({
        data: { orgId, ...body, startsAt: new Date(body.startsAt), endsAt: new Date(body.endsAt) },
      });
      res.status(201).json({ window });
    } catch (err) {
      next(err);
    }
  }
);

monitoringRouter.put(
  '/maintenance-windows/:orgId/:id',
  requireOrg('ADMIN'),
  async (req, res, next) => {
    try {
      const id = (req.params as Record<string, string>).id;
      const body = z
        .object({
          name: z.string().min(1).optional(),
          startsAt: z.string().datetime().optional(),
          endsAt: z.string().datetime().optional(),
          recurring: z.boolean().optional(),
          enabled: z.boolean().optional(),
        })
        .parse(req.body);

      const data: Record<string, unknown> = { ...body };
      if (body.startsAt) data.startsAt = new Date(body.startsAt);
      if (body.endsAt) data.endsAt = new Date(body.endsAt);

      const window = await maintenanceWindowRepository.update({ where: { id }, data });
      res.json({ window });
    } catch (err) {
      next(err);
    }
  }
);

monitoringRouter.delete(
  '/maintenance-windows/:orgId/:id',
  requireOrg('ADMIN'),
  async (req, res, next) => {
    try {
      await maintenanceWindowRepository.delete({
        where: { id: (req.params as Record<string, string>).id },
      });
      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  }
);

// Uptime / SLA per service and server for the given period
// --- Firewall rules ---
monitoringRouter.get('/firewall-rules/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const rules = await firewallRuleRepository.findMany({
      where: { orgId },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ rules });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.post('/firewall-rules/:orgId', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const body = z
      .object({
        name: z.string().min(1),
        direction: z.enum(['INGRESS', 'EGRESS']),
        source: z.string().min(1),
        destination: z.string().min(1),
        port: z.string().min(1),
        protocol: z.string().default('tcp'),
        action: z.enum(['ALLOW', 'DENY']),
      })
      .parse(req.body);

    const rule = await firewallRuleRepository.create({ data: { orgId, ...body } });
    res.status(201).json({ rule });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.put('/firewall-rules/:orgId/:id', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const id = (req.params as Record<string, string>).id;
    const body = z
      .object({
        name: z.string().min(1).optional(),
        direction: z.enum(['INGRESS', 'EGRESS']).optional(),
        source: z.string().min(1).optional(),
        destination: z.string().min(1).optional(),
        port: z.string().min(1).optional(),
        protocol: z.string().optional(),
        action: z.enum(['ALLOW', 'DENY']).optional(),
        enabled: z.boolean().optional(),
      })
      .parse(req.body);

    const rule = await firewallRuleRepository.update({ where: { id }, data: body });
    res.json({ rule });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.delete(
  '/firewall-rules/:orgId/:id',
  requireOrg('ADMIN'),
  async (req, res, next) => {
    try {
      await firewallRuleRepository.delete({
        where: { id: (req.params as Record<string, string>).id },
      });
      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  }
);

// Certificate transparency monitoring
monitoringRouter.get('/ct-logs/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const monitors = await ctLogMonitorRepository.findMany({
      where: { orgId },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ monitors });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.post('/ct-logs/:orgId', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const body = z.object({ domain: z.string().min(1) }).parse(req.body);

    let monitor = await ctLogMonitorRepository.findFirst({ where: { orgId, domain: body.domain } });
    if (!monitor) {
      monitor = await ctLogMonitorRepository.create({ data: { orgId, domain: body.domain } });
    }

    const job = await jobRepository.create({
      data: { orgId, type: 'SECURITY_SCAN', triggeredById: req.user!.userId },
    });
    await jobQueue.add('ct-log-check', { jobId: job.id, monitorId: monitor.id }, { attempts: 1 });

    res.status(201).json({ monitor, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// Incident timeline / post-mortem
monitoringRouter.get('/incidents/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const incidents = await incidentRepository.findMany({
      where: { orgId },
      orderBy: { startedAt: 'desc' },
    });
    res.json({ incidents });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.post('/incidents/:orgId', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const body = z
      .object({
        title: z.string().min(1),
        severity: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']),
        status: z.enum(['OPEN', 'RESOLVED', 'CLOSED']).default('OPEN'),
        timeline: z
          .array(z.object({ timestamp: z.string().datetime(), event: z.string() }))
          .default([]),
        postMortem: z.string().optional(),
      })
      .parse(req.body);

    const incident = await incidentRepository.create({
      data: {
        orgId,
        title: body.title,
        severity: body.severity,
        status: body.status,
        timeline: body.timeline,
        postMortem: body.postMortem,
        resolvedAt: body.status === 'RESOLVED' || body.status === 'CLOSED' ? new Date() : undefined,
      },
    });

    res.status(201).json({ incident });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.put('/incidents/:orgId/:id', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const id = (req.params as Record<string, string>).id;
    const body = z
      .object({
        title: z.string().min(1).optional(),
        severity: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']).optional(),
        status: z.enum(['OPEN', 'RESOLVED', 'CLOSED']).optional(),
        timeline: z
          .array(z.object({ timestamp: z.string().datetime(), event: z.string() }))
          .optional(),
        postMortem: z.string().optional().nullable(),
      })
      .parse(req.body);

    const data: Record<string, unknown> = { ...body };
    if (body.status === 'RESOLVED' || body.status === 'CLOSED') {
      data.resolvedAt = new Date();
    }

    const incident = await incidentRepository.update({ where: { id }, data });
    res.json({ incident });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.delete('/incidents/:orgId/:id', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    await incidentRepository.delete({ where: { id: (req.params as Record<string, string>).id } });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

monitoringRouter.get('/uptime/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const days = Math.min(Number(req.query.days) || 30, 365);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const [services, servers] = await Promise.all([
      serviceRepository.findMany({ where: { orgId }, select: { id: true, name: true } }),
      serverRepository.findMany({ where: { orgId }, select: { id: true, name: true } }),
    ]);

    const serviceIds = new Set(services.map((s) => s.id));
    const serverIds = new Set(servers.map((s) => s.id));

    const results = await healthCheckResultRepository.findMany({
      where: {
        checkedAt: { gte: since },
        OR: [
          { targetType: 'SERVICE', targetId: { in: Array.from(serviceIds) } },
          { targetType: 'SERVER', targetId: { in: Array.from(serverIds) } },
        ],
      },
      select: { targetType: true, targetId: true, status: true },
    });

    const totals = new Map<string, { name: string; total: number; up: number }>();
    for (const s of services) totals.set(`SERVICE:${s.id}`, { name: s.name, total: 0, up: 0 });
    for (const s of servers) totals.set(`SERVER:${s.id}`, { name: s.name, total: 0, up: 0 });

    for (const r of results) {
      const key = `${r.targetType}:${r.targetId}`;
      const entry = totals.get(key);
      if (!entry) continue;
      entry.total++;
      if (r.status === 'UP') entry.up++;
    }

    const uptime = Array.from(totals.entries())
      .filter(([, v]) => v.total > 0)
      .map(([key, v]) => ({
        type: key.split(':')[0],
        id: key.split(':')[1],
        name: v.name,
        uptime: v.total > 0 ? Math.round((v.up / v.total) * 1000) / 10 : null,
        checks: v.total,
      }));

    res.json({ days, uptime });
  } catch (err) {
    next(err);
  }
});
