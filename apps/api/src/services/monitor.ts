import { alertRepository } from '../repositories/alert.js';
import { alertRuleRepository } from '../repositories/alertRule.js';
import { backupRepository } from '../repositories/backup.js';
import { providerRepository } from '../repositories/provider.js';
import { backupScheduleRepository } from '../repositories/backupSchedule.js';
import { healthCheckResultRepository } from '../repositories/healthCheckResult.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { serviceLogRepository } from '../repositories/serviceLog.js';
import { logger } from '../lib/logger.js';
import https from 'https';
import http from 'http';
import tls from 'tls';
import net from 'net';
import * as fs from 'fs/promises';
import * as path from 'path';
import { getServiceDefinition, type ServiceDefinition } from './catalog.js';
import { createProvider } from '../providers/registry.js';
import type {
  HealthCheckResult,
  AlertRule,
  HealthStatus,
  MonitorTargetType,
} from '../generated/prisma/client.js';

const INSECURE_AGENT = new https.Agent({ rejectUnauthorized: false });

/**
 * Calculate total size of a directory in gigabytes (recursive, best-effort).
 */
async function dirSizeGb(dirPath: string): Promise<number> {
  let totalBytes = 0;

  async function walk(currentPath: string): Promise<void> {
    const entries = await fs.readdir(currentPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentPath, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const stat = await fs.stat(fullPath);
        totalBytes += stat.size;
      }
    }
  }

  try {
    await walk(dirPath);
  } catch {
    // Directory may not exist yet → 0 GB
    return 0;
  }

  return totalBytes / (1024 * 1024 * 1024);
}

// ---------------------------------------------------------------------------
// Health Probes
// ---------------------------------------------------------------------------

async function httpProbe(
  host: string,
  port: number,
  path: string,
  timeoutMs: number
): Promise<{ status: HealthStatus; latencyMs: number; statusCode?: number; error?: string }> {
  const start = Date.now();
  const protocol = port === 443 || port === 8200 ? https : http;

  return new Promise((resolve) => {
    const req = protocol.get(
      {
        hostname: host,
        port,
        path,
        timeout: timeoutMs,
        agent: port === 443 || port === 8200 ? INSECURE_AGENT : undefined,
      },
      (res) => {
        res.resume();
        const latencyMs = Date.now() - start;
        const ok = (res.statusCode ?? 500) < 400;
        resolve({
          status: ok ? 'UP' : 'DEGRADED',
          latencyMs,
          statusCode: res.statusCode,
        });
      }
    );
    req.on('error', (err) => {
      resolve({ status: 'DOWN', latencyMs: Date.now() - start, error: err.message });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ status: 'DOWN', latencyMs: timeoutMs, error: 'timeout' });
    });
  });
}

async function tcpProbe(
  host: string,
  port: number,
  timeoutMs: number
): Promise<{ status: HealthStatus; latencyMs: number; error?: string }> {
  const start = Date.now();
  return new Promise((resolve) => {
    const sock = net.connect({ host, port, timeout: timeoutMs }, () => {
      sock.destroy();
      resolve({ status: 'UP', latencyMs: Date.now() - start });
    });
    sock.on('error', (err) => {
      resolve({ status: 'DOWN', latencyMs: Date.now() - start, error: err.message });
    });
    sock.on('timeout', () => {
      sock.destroy();
      resolve({ status: 'DOWN', latencyMs: timeoutMs, error: 'timeout' });
    });
  });
}

async function certExpiryProbe(
  host: string,
  port: number
): Promise<{ daysUntilExpiry: number; expiresAt: string } | null> {
  return new Promise((resolve) => {
    const sock = tls.connect({ host, port, rejectUnauthorized: false, timeout: 5000 }, () => {
      const cert = sock.getPeerCertificate();
      sock.destroy();
      if (cert?.valid_to) {
        const expiresAt = new Date(cert.valid_to);
        const daysUntilExpiry = Math.floor(
          (expiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)
        );
        resolve({ daysUntilExpiry, expiresAt: expiresAt.toISOString() });
      } else {
        resolve(null);
      }
    });
    sock.on('error', () => resolve(null));
    sock.on('timeout', () => {
      sock.destroy();
      resolve(null);
    });
  });
}

// ---------------------------------------------------------------------------
// Monitor Service
// ---------------------------------------------------------------------------

export class MonitorService {
  /**
   * Run all health checks and return results.
   */
  async collectAll(): Promise<HealthCheckResult[]> {
    const results: Array<Omit<HealthCheckResult, 'id'>> = [];

    // 1. Service health checks
    const services = await serviceRepository.findMany({
      where: { status: 'RUNNING', maintenanceMode: false },
      select: {
        id: true,
        catalogSlug: true,
        name: true,
        ipAddress: true,
        vmId: true,
        healthCheckPath: true,
        healthCheckPort: true,
        server: { select: { provider: { select: { type: true, credentials: true } } } },
      },
    });

    for (const service of services) {
      const def = await getServiceDefinition(service.catalogSlug);
      if (!def?.healthCheck || !service.ipAddress) continue;

      const hc = {
        ...def.healthCheck,
        path: service.healthCheckPath || def.healthCheck.path || '/',
        port: service.healthCheckPort || def.healthCheck.port,
      };

      // Try direct HTTP/TCP probe first
      let probe =
        hc.type === 'tcp'
          ? await tcpProbe(service.ipAddress, hc.port, (hc.timeout ?? 5) * 1000)
          : await httpProbe(service.ipAddress, hc.port, hc.path || '/', (hc.timeout ?? 5) * 1000);

      // If direct probe fails and service has a VM ID, fall back to Proxmox API VM status check.
      // This handles the case where the orchestrator can't directly reach the VM network
      // (e.g., running on a developer machine outside the Proxmox subnet).
      if (probe.status === 'DOWN' && service.vmId && service.server?.provider) {
        try {
          const provider = service.server.provider;
          if (provider.type === 'PROXMOX') {
            const infra = createProvider(
              'PROXMOX',
              provider.credentials as Record<string, unknown>
            );
            const vm = await infra.getVM(String(service.vmId));
            infra.disconnect();
            if (vm && vm.status === 'running') {
              probe = { status: 'UP', latencyMs: 0, error: undefined };
            }
          }
        } catch {
          // Proxmox API also unreachable — keep DOWN status
        }
      }

      results.push({
        targetType: 'SERVICE',
        targetId: service.id,
        targetName: service.name,
        status: probe.status,
        latencyMs: probe.latencyMs,
        statusCode: 'statusCode' in probe ? ((probe as any).statusCode ?? null) : null,
        error: probe.error ?? null,
        metadata: null,
        checkedAt: new Date(),
      } as any);
    }

    // 1b. APEX deep health checks
    const apexServices = services.filter((s) => s.catalogSlug === 'apex');
    for (const service of apexServices) {
      try {
        const { resolveApexTargets, runOnDb, runOnWeb } = await import('./apex/common.js');
        const targets = await resolveApexTargets(service as any);

        // DB status
        const dbStatusRes = await runOnDb(
          targets,
          'sudo -u oracle bash -c "source /etc/profile.d/oracle.sh && echo \\"select status from v\\$instance;\\" | sqlplus -s / as sysdba"',
          { timeout: 30000 }
        );
        const dbStatus = dbStatusRes.stdout.includes('OPEN') ? 'UP' : 'DOWN';

        // Session count
        const sessionsRes = await runOnDb(
          targets,
          'sudo -u oracle bash -c "source /etc/profile.d/oracle.sh && echo \\"select count(*) from v\\$session;\\" | sqlplus -s / as sysdba"',
          { timeout: 30000 }
        );
        const sessions = parseInt(sessionsRes.stdout.trim().split('\n').pop() || '0', 10);

        // Tablespace usage
        const tbsRes = await runOnDb(
          targets,
          'sudo -u oracle bash -c "source /etc/profile.d/oracle.sh && echo \\"select round(sum(bytes)/1024/1024/1024,2) used_gb, round(sum(maxbytes)/1024/1024/1024,2) max_gb from dba_data_files;\\" | sqlplus -s / as sysdba"',
          { timeout: 30000 }
        );
        const tbsLines = tbsRes.stdout.trim().split('\n');
        const tbsLast = tbsLines[tbsLines.length - 1] || '';
        const [usedGb, maxGb] = tbsLast.split(/\s+/).map(Number);

        // Listener
        const listenerProbe = await tcpProbe(targets.dbIp, 1521, 5000);

        // ORDS
        const ordsRes = await runOnWeb(targets, 'systemctl is-active tomcat', { timeout: 10000 });
        const ordsUp = ordsRes.stdout.trim() === 'active';

        // Tomcat memory
        const memRes = await runOnWeb(
          targets,
          'systemctl show tomcat -p MemoryCurrent -p MemoryMax',
          { timeout: 10000 }
        );
        const memLines = memRes.stdout.trim().split('\n');
        let memCurrent = 0,
          memMax = 0;
        for (const line of memLines) {
          if (line.startsWith('MemoryCurrent=')) memCurrent = parseInt(line.split('=')[1], 10);
          if (line.startsWith('MemoryMax=')) memMax = parseInt(line.split('=')[1], 10);
        }
        const memPct = memMax > 0 ? Math.round((memCurrent / memMax) * 100) : null;

        const overall =
          dbStatus === 'UP' && listenerProbe.status === 'UP' && ordsUp ? 'UP' : 'DEGRADED';

        results.push({
          targetType: 'SERVICE',
          targetId: service.id,
          targetName: `${service.name} (deep)`,
          status: overall,
          latencyMs: null,
          statusCode: null,
          error: overall === 'DEGRADED' ? 'One or more APEX components degraded' : null,
          metadata: {
            checks: {
              dbStatus,
              sessions,
              tablespace: { usedGb, maxGb },
              listener: listenerProbe.status,
              ordsUp,
              tomcatMemPct: memPct,
            },
          } as any,
          checkedAt: new Date(),
        } as any);
      } catch (err: any) {
        results.push({
          targetType: 'SERVICE',
          targetId: service.id,
          targetName: `${service.name} (deep)`,
          status: 'DOWN',
          latencyMs: null,
          statusCode: null,
          error: err.message,
          metadata: null,
          checkedAt: new Date(),
        } as any);
      }
    }

    // 1c. APEX alert-log ORA- error counts (from aggregated service logs)
    for (const service of apexServices) {
      try {
        const since = new Date(Date.now() - 15 * 60 * 1000);
        const oraErrors = await serviceLogRepository.count({
          where: {
            serviceId: service.id,
            source: 'oracle-alert',
            level: 'ERROR',
            loggedAt: { gte: since },
          },
        });

        results.push({
          targetType: 'SERVICE',
          targetId: service.id,
          targetName: `${service.name} (alert-log)`,
          status: oraErrors > 0 ? 'DEGRADED' : 'UP',
          latencyMs: null,
          statusCode: null,
          error: oraErrors > 0 ? `${oraErrors} ORA- error(s) in the last 15 min` : null,
          metadata: { oraErrors } as any,
          checkedAt: new Date(),
        } as any);
      } catch (err: any) {
        // Best-effort — a counting hiccup must not fail the whole collection
        logger.error(`APEX alert-log check failed for service ${service.id}:`, err.message);
      }
    }

    // 2. Server stats (Proxmox)
    const servers = await serverRepository.findMany({
      where: { status: { in: ['READY', 'CONNECTED'] }, maintenanceMode: false },
      include: { provider: true },
    });

    for (const server of servers) {
      try {
        const infra = createProvider(
          server.provider.type,
          server.provider.credentials as Record<string, unknown>
        );
        // Use first node for stats (most homelab setups have one node)
        const nodes = await infra.listNodes();
        const nodeId = nodes[0]?.id;
        if (!nodeId) {
          infra.disconnect();
          continue;
        }

        const stats = await infra.getNodeStats(String(nodeId));
        infra.disconnect();

        if (stats) {
          const cpuPct = stats.maxCpu > 0 ? stats.cpu / stats.maxCpu : 0;
          const memPct = stats.maxMem > 0 ? stats.mem / stats.maxMem : 0;
          const diskPct = stats.maxDisk > 0 ? stats.disk / stats.maxDisk : 0;

          await serverRepository.update({
            where: { id: server.id },
            data: {
              cpuUsage: cpuPct,
              memoryUsage: memPct,
              diskUsage: diskPct,
              lastSyncAt: new Date(),
            },
          });

          const degraded = cpuPct > 0.9 || memPct > 0.9 || diskPct > 0.85;
          results.push({
            targetType: 'SERVER',
            targetId: server.id,
            targetName: server.name,
            status: degraded ? 'DEGRADED' : 'UP',
            latencyMs: null,
            statusCode: null,
            error: null,
            metadata: stats as any,
            checkedAt: new Date(),
          });
        }
      } catch (err: any) {
        results.push({
          targetType: 'SERVER',
          targetId: server.id,
          targetName: server.name,
          status: 'DOWN',
          latencyMs: null,
          statusCode: null,
          error: err.message,
          metadata: null,
          checkedAt: new Date(),
        });
      }
    }

    // 3. Queue health
    try {
      const { jobQueue } = await import('../lib/queue.js');
      const [waiting, active, failed, delayed] = await Promise.all([
        jobQueue.getWaitingCount(),
        jobQueue.getActiveCount(),
        jobQueue.getFailedCount(),
        jobQueue.getDelayedCount(),
      ]);

      const queueDepth = waiting + delayed;
      results.push({
        targetType: 'QUEUE',
        targetId: null,
        targetName: 'Job Queue',
        status: queueDepth > 50 ? 'DEGRADED' : 'UP',
        latencyMs: null,
        statusCode: null,
        error: null,
        metadata: { waiting, active, failed, delayed, depth: queueDepth } as any,
        checkedAt: new Date(),
      });
    } catch (err: any) {
      results.push({
        targetType: 'QUEUE',
        targetId: null,
        targetName: 'Job Queue',
        status: 'DOWN',
        latencyMs: null,
        statusCode: null,
        error: err.message,
        metadata: null,
        checkedAt: new Date(),
      });
    }

    // 4. Backup freshness
    const backupTypes = ['POSTGRES_DUMP', 'TF_STATE', 'OPENBAO_SNAPSHOT'] as const;
    for (const bt of backupTypes) {
      const latest = await backupRepository.findFirst({
        where: { type: bt, status: 'COMPLETED' },
        orderBy: { completedAt: 'desc' },
        select: { completedAt: true },
      });

      const ageHours = latest?.completedAt
        ? (Date.now() - latest.completedAt.getTime()) / (1000 * 60 * 60)
        : Infinity;

      // Fresh cycles have no backups until their first cron window — flag the
      // gap as PENDING (metadata) instead of DOWN for the first 24h so a brand
      // new install does not scream UNHEALTHY all day.
      let pending = false;
      if (ageHours === Infinity) {
        const schedule = await backupScheduleRepository.findFirst({
          where: { type: bt },
          select: { createdAt: true },
        });
        pending = !!schedule && Date.now() - schedule.createdAt.getTime() < 24 * 60 * 60 * 1000;
      }

      results.push({
        targetType: 'BACKUP',
        targetId: bt,
        targetName: `Backup: ${bt}`,
        status: ageHours > 48 ? 'DOWN' : ageHours > 26 ? 'DEGRADED' : 'UP',
        latencyMs: null,
        statusCode: null,
        error:
          ageHours === Infinity
            ? pending
              ? 'Awaiting the first scheduled backup run'
              : 'No backup found'
            : null,
        metadata: {
          ageHours: Math.round(ageHours * 10) / 10,
          lastBackup: latest?.completedAt?.toISOString() ?? null,
          pending,
        } as any,
        checkedAt: new Date(),
      });
    }

    // 5. PostgreSQL WAL archive size (PITR)
    try {
      const walArchiveSizeGb = await dirSizeGb('/wal-archive');
      results.push({
        targetType: 'ORCHESTRATOR',
        targetId: null,
        targetName: 'WAL Archive',
        status: walArchiveSizeGb > 50 ? 'DOWN' : walArchiveSizeGb > 20 ? 'DEGRADED' : 'UP',
        latencyMs: null,
        statusCode: null,
        error: null,
        metadata: { walArchiveSizeGb } as any,
        checkedAt: new Date(),
      });
    } catch (err: any) {
      results.push({
        targetType: 'ORCHESTRATOR',
        targetId: null,
        targetName: 'WAL Archive',
        status: 'DOWN',
        latencyMs: null,
        statusCode: null,
        error: err.message,
        metadata: null,
        checkedAt: new Date(),
      });
    }

    // 6. VM thin pool utilisation (Proxmox storage API)
    // Thin pools overcommit: guest discards return space only while Data%
    // stays low, so growth here is the early-warning signal for the whole
    // platform. Queried through the default PROXMOX provider's API token —
    // no SSH, no new credentials.
    try {
      const provider = await providerRepository.findFirst({
        where: { type: 'PROXMOX' },
        select: { credentials: true },
      });
      const creds = (provider?.credentials ?? {}) as Record<string, unknown>;
      const endpoint = String(creds.endpoint ?? '').replace(/\/$/, '');
      const node = String(creds.defaultNode ?? '');
      if (provider && endpoint && node && creds.tokenId && creds.tokenSecret) {
        const pools = await pveGetJson(
          endpoint,
          node,
          String(creds.tokenId),
          String(creds.tokenSecret),
          Boolean(creds.insecureTls)
        );
        for (const pool of pools) {
          const pct = Math.round((pool.used_fraction ?? 0) * 1000) / 10;
          results.push({
            targetType: 'ORCHESTRATOR',
            targetId: `thinpool-${pool.storage}`,
            targetName: `Thin pool ${pool.storage}`,
            status: pct > 90 ? 'DOWN' : pct > 75 ? 'DEGRADED' : 'UP',
            latencyMs: null,
            statusCode: null,
            error: null,
            metadata: { thinPoolUsedPct: pct } as any,
            checkedAt: new Date(),
          });
        }
      }
    } catch {
      // Pre-provider installs and transient API errors: no storage row
      // this round — the alert rule simply has nothing to match.
    }

    // 7. Certificate expiry
    for (const service of services) {
      if (!service.ipAddress) continue;

      // Check TLS on known HTTPS ports
      const tlsPort =
        service.catalogSlug === 'openbao' ? 8200 : service.catalogSlug === 'traefik' ? 443 : null;
      if (!tlsPort) continue;

      const certInfo = await certExpiryProbe(service.ipAddress, tlsPort);
      if (certInfo) {
        results.push({
          targetType: 'CERTIFICATE',
          targetId: service.id,
          targetName: `Cert: ${service.name}`,
          status:
            certInfo.daysUntilExpiry < 7
              ? 'DOWN'
              : certInfo.daysUntilExpiry < 30
                ? 'DEGRADED'
                : 'UP',
          latencyMs: null,
          statusCode: null,
          error: null,
          metadata: certInfo as any,
          checkedAt: new Date(),
        });
      }
    }

    // Persist results
    const saved = await Promise.all(
      results.map((r) => healthCheckResultRepository.create({ data: r as any }))
    );

    return saved;
  }

  /**
   * Evaluate alert rules against latest health check results.
   */
  async evaluateAlerts(results: HealthCheckResult[]): Promise<void> {
    const rules = await alertRuleRepository.findMany({ where: { enabled: true } });

    for (const rule of rules) {
      // Find the first matching result that actually carries the rule's
      // metric. (Plain service probes have no metadata — without this scan,
      // metric-specific rules like apex_* would never evaluate.)
      const candidates = results.filter(
        (r) =>
          r.targetType === rule.targetType &&
          (rule.targetId === null || r.targetId === rule.targetId)
      );
      let match: HealthCheckResult | null = null;
      let value: number | null = null;
      for (const candidate of candidates) {
        const v = this.extractMetric(candidate, rule.metric);
        if (v !== null) {
          match = candidate;
          value = v;
          break;
        }
      }
      if (!match || value === null) continue;

      // Evaluate condition
      const triggered = this.evaluateCondition(value, rule.operator, rule.threshold);

      // Find existing firing alert
      const existingAlert = await alertRepository.findFirst({
        where: { ruleId: rule.id, status: 'FIRING' },
      });

      if (triggered) {
        if (existingAlert) {
          // Check cooldown
          const cooldownMs = rule.cooldownMinutes * 60 * 1000;
          if (Date.now() - existingAlert.firedAt.getTime() < cooldownMs) continue;
        }

        // Fire new alert (or re-fire after cooldown)
        if (!existingAlert) {
          const alert = await alertRepository.create({
            data: {
              ruleId: rule.id,
              severity: rule.severity,
              title: `${rule.name}: ${match.targetName}`,
              message: `${rule.metric} is ${value} (threshold: ${rule.operator} ${rule.threshold})`,
              metadata: { value, threshold: rule.threshold, targetName: match.targetName } as any,
            },
          });

          // Notify
          const { notifyAlert } = await import('./alert-notifier.js');
          await notifyAlert(alert, rule);
        }
      } else if (existingAlert) {
        // Resolve
        await alertRepository.update({
          where: { id: existingAlert.id },
          data: { status: 'RESOLVED', resolvedAt: new Date() },
        });

        const { notifyAlertResolved } = await import('./alert-notifier.js');
        await notifyAlertResolved(existingAlert);
      }
    }
  }

  private extractMetric(result: HealthCheckResult, metric: string): number | null {
    const meta = result.metadata as Record<string, any> | null;

    switch (metric) {
      case 'status':
        return result.status === 'DOWN' ? 0 : result.status === 'DEGRADED' ? 1 : 2;
      case 'cpu':
        return meta?.cpuUsage ?? null;
      case 'memory':
        return meta?.memoryUsage ?? null;
      case 'disk':
        return meta?.diskUsage ?? null;
      case 'thin_pool_used_pct':
        return meta?.thinPoolUsedPct ?? null;
      case 'queue_depth':
        return meta?.depth ?? null;
      case 'backup_age':
        return meta?.ageHours ?? null;
      case 'cert_expiry':
        return meta?.daysUntilExpiry ?? null;
      case 'latency':
        return result.latencyMs ?? null;
      // APEX deep-check metrics (metadata.checks from the apex section of collectAll)
      case 'apex_db_up':
        return meta?.checks?.dbStatus === 'UP' ? 1 : meta?.checks?.dbStatus ? 0 : null;
      case 'apex_ords_up':
        return meta?.checks?.ordsUp === true ? 1 : meta?.checks?.ordsUp === false ? 0 : null;
      case 'apex_tomcat_mem_pct':
        return meta?.checks?.tomcatMemPct ?? null;
      case 'apex_ora_errors':
        return meta?.oraErrors ?? null;
      case 'wal_archive_size_gb':
        return meta?.walArchiveSizeGb ?? null;
      default:
        return null;
    }
  }

  private evaluateCondition(value: number, operator: string, threshold: number): boolean {
    switch (operator) {
      case 'GT':
        return value > threshold;
      case 'LT':
        return value < threshold;
      case 'EQ':
        return value === threshold;
      case 'NEQ':
        return value !== threshold;
      default:
        return false;
    }
  }

  /**
   * Seed default alert rules on first run.
   */
  async seedDefaultRules(): Promise<void> {
    const count = await alertRuleRepository.count();
    if (count > 0) return;

    const defaults = [
      {
        name: 'Service Down',
        targetType: 'SERVICE' as const,
        metric: 'status',
        operator: 'EQ' as const,
        threshold: 0,
        severity: 'CRITICAL' as const,
        cooldownMinutes: 15,
        channels: ['email', 'in_app'],
      },
      {
        name: 'Server CPU > 90%',
        targetType: 'SERVER' as const,
        metric: 'cpu',
        operator: 'GT' as const,
        threshold: 0.9,
        severity: 'WARNING' as const,
        cooldownMinutes: 60,
        channels: ['in_app'],
      },
      {
        name: 'Thin Pool > 80%',
        targetType: 'ORCHESTRATOR' as const,
        metric: 'thin_pool_used_pct',
        operator: 'GT' as const,
        threshold: 80,
        severity: 'CRITICAL' as const,
        cooldownMinutes: 60,
        channels: ['email', 'in_app'],
      },
      {
        name: 'Server Disk > 85%',
        targetType: 'SERVER' as const,
        metric: 'disk',
        operator: 'GT' as const,
        threshold: 0.85,
        severity: 'WARNING' as const,
        cooldownMinutes: 120,
        channels: ['email', 'in_app'],
      },
      {
        name: 'Queue Depth > 50',
        targetType: 'QUEUE' as const,
        metric: 'queue_depth',
        operator: 'GT' as const,
        threshold: 50,
        severity: 'WARNING' as const,
        cooldownMinutes: 30,
        channels: ['in_app'],
      },
      {
        name: 'Backup Stale > 48h',
        targetType: 'BACKUP' as const,
        metric: 'backup_age',
        operator: 'GT' as const,
        threshold: 48,
        severity: 'CRITICAL' as const,
        cooldownMinutes: 360,
        channels: ['email', 'in_app'],
      },
      {
        name: 'Cert Expiry < 14 days',
        targetType: 'CERTIFICATE' as const,
        metric: 'cert_expiry',
        operator: 'LT' as const,
        threshold: 14,
        severity: 'WARNING' as const,
        cooldownMinutes: 1440,
        channels: ['email', 'in_app'],
      },
      {
        name: 'WAL Archive > 20 GB',
        targetType: 'ORCHESTRATOR' as const,
        metric: 'wal_archive_size_gb',
        operator: 'GT' as const,
        threshold: 20,
        severity: 'WARNING' as const,
        cooldownMinutes: 1440,
        channels: ['email', 'in_app'],
      },
    ];

    for (const rule of defaults) {
      await alertRuleRepository.create({ data: rule });
    }
  }

  /**
   * Seed APEX-specific alert rules. Idempotent by name — unlike
   * seedDefaultRules() this also runs when other rules already exist.
   * Non-apex services never produce these metrics (extractMetric returns
   * null without metadata.checks), so the rules only fire on apex targets.
   */
  async seedApexRules(): Promise<void> {
    const apexRules = [
      {
        name: 'APEX Database Down',
        targetType: 'SERVICE' as const,
        metric: 'apex_db_up',
        operator: 'EQ' as const,
        threshold: 0,
        severity: 'CRITICAL' as const,
        cooldownMinutes: 15,
        channels: ['email', 'in_app'],
      },
      {
        name: 'APEX ORDS Down',
        targetType: 'SERVICE' as const,
        metric: 'apex_ords_up',
        operator: 'EQ' as const,
        threshold: 0,
        severity: 'CRITICAL' as const,
        cooldownMinutes: 15,
        channels: ['email', 'in_app'],
      },
      {
        name: 'APEX Tomcat Memory > 90%',
        targetType: 'SERVICE' as const,
        metric: 'apex_tomcat_mem_pct',
        operator: 'GT' as const,
        threshold: 90,
        severity: 'WARNING' as const,
        cooldownMinutes: 60,
        channels: ['in_app'],
      },
      {
        name: 'APEX Alert Log ORA- Errors',
        targetType: 'SERVICE' as const,
        metric: 'apex_ora_errors',
        operator: 'GT' as const,
        threshold: 0,
        severity: 'WARNING' as const,
        cooldownMinutes: 60,
        channels: ['email', 'in_app'],
      },
    ];

    for (const rule of apexRules) {
      const existing = await alertRuleRepository.findFirst({ where: { name: rule.name } });
      if (!existing) {
        await alertRuleRepository.create({ data: rule });
      }
    }
  }

  /**
   * Prune old health check results (keep 7 days), aggregated service logs
   * (keep 14 days), and resolved alerts (30 days).
   */
  async cleanup(): Promise<number> {
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const { count } = await healthCheckResultRepository.deleteMany({
      where: { checkedAt: { lt: cutoff } },
    });

    // apex-logs-collect inserts every 5 minutes per service — without
    // pruning the service_logs table grows unboundedly.
    const logCutoff = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const { count: logCount } = await serviceLogRepository.deleteMany({
      where: { loggedAt: { lt: logCutoff } },
    });
    if (logCount > 0) {
      logger.log(`Cleanup: pruned ${logCount} service log(s) older than 14 days`);
    }

    // Also clean resolved alerts older than 30 days
    const alertCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    await alertRepository.deleteMany({
      where: { status: 'RESOLVED', resolvedAt: { lt: alertCutoff } },
    });

    return count;
  }
}

// ---------------------------------------------------------------------------
// Proxmox storage listing (thin pool utilisation)
// ---------------------------------------------------------------------------
interface PveStorageEntry {
  storage: string;
  type: string;
  used_fraction?: number;
}

async function pveGetJson(
  endpoint: string,
  node: string,
  tokenId: string,
  tokenSecret: string,
  insecureTls: boolean
): Promise<PveStorageEntry[]> {
  const url = `${endpoint}/api2/json/nodes/${node}/storage`;
  const body = await new Promise<string>((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: { Authorization: `PVEAPIToken=${tokenId}=${tokenSecret}` },
        rejectUnauthorized: !insecureTls,
        timeout: 8000,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => resolve(data));
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
  const parsed = JSON.parse(body) as { data?: PveStorageEntry[] };
  return (parsed.data ?? []).filter((p) => typeof p.used_fraction === 'number');
}
