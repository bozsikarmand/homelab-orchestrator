import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: true };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

const requestMetricsMock = vi.hoisted(() =>
  vi.fn(() => ({
    byMethod: { GET: 10, POST: 3 },
    durationBucketDefs: [0.05, 0.1, 0.5],
    durationBuckets: { 0.05: 2, 0.1: 5, 0.5: 8, '+Inf': 9 },
    durationSumSeconds: 12.5,
    durationCount: 9,
  }))
);

vi.mock('../middleware/requestLogger.js', () => ({
  getRequestMetrics: requestMetricsMock,
  requestLogger: (_req: any, _res: any, next: any) => next(),
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/backup.js', () => ({
  backupRepository: repoMockH(['groupBy', 'findFirst']),
}));
vi.mock('../repositories/healthCheckResult.js', () => ({
  healthCheckResultRepository: repoMockH(['findMany']),
}));
vi.mock('../repositories/job.js', () => ({
  jobRepository: repoMockH(['groupBy', 'count']),
}));
vi.mock('../repositories/server.js', () => ({ serverRepository: repoMockH(['count']) }));
vi.mock('../repositories/service.js', () => ({
  serviceRepository: repoMockH(['groupBy', 'findMany']),
}));

import { serviceRepository } from '../repositories/service.js';
import { serverRepository } from '../repositories/server.js';
import { jobRepository } from '../repositories/job.js';
import { backupRepository } from '../repositories/backup.js';
import { healthCheckResultRepository } from '../repositories/healthCheckResult.js';
import { clearMetricsCache, metricsRouter } from './metrics.js';

const services = serviceRepository as any;
const servers = serverRepository as any;
const jobs = jobRepository as any;
const backups = backupRepository as any;
const health = healthCheckResultRepository as any;

let app: express.Express;
let originalToken: string | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  clearMetricsCache();
  originalToken = process.env.METRICS_TOKEN;
  delete process.env.METRICS_TOKEN;
  // default repository responses so the render path never throws
  services.groupBy.mockResolvedValue([]);
  servers.count.mockResolvedValue(0);
  jobs.groupBy.mockResolvedValue([]);
  jobs.count.mockResolvedValue(0);
  backups.groupBy.mockResolvedValue([]);
  backups.findFirst.mockResolvedValue(null);
  health.findMany.mockResolvedValue([]);
  app = express();
  app.use('/metrics', metricsRouter);
});

afterEach(() => {
  if (originalToken === undefined) delete process.env.METRICS_TOKEN;
  else process.env.METRICS_TOKEN = originalToken;
});

describe('metrics endpoint', () => {
  it('requires the bearer token when METRICS_TOKEN is set', async () => {
    process.env.METRICS_TOKEN = 'metrics-secret';

    expect((await request(app).get('/metrics')).status).toBe(403);
    expect((await request(app).get('/metrics').set('Authorization', 'Bearer wrong')).status).toBe(
      403
    );
    expect(
      (await request(app).get('/metrics').set('Authorization', 'Bearer metrics-secret')).status
    ).toBe(200);
  });

  it('falls back to session auth without a metrics token', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
  });

  it('renders Prometheus gauges from repository aggregates', async () => {
    services.groupBy.mockResolvedValue([
      { status: 'RUNNING', _count: 3 },
      { status: 'STOPPED', _count: 1 },
    ]);
    servers.count.mockResolvedValue(2);
    jobs.groupBy.mockResolvedValue([{ status: 'COMPLETED', _count: 7 }]);
    jobs.count.mockResolvedValue(1);
    backups.groupBy.mockResolvedValue([{ type: 'POSTGRES_DUMP', status: 'COMPLETED', _count: 4 }]);
    backups.findFirst.mockResolvedValue({ completedAt: new Date('2026-09-15T12:00:00Z') });
    health.findMany.mockResolvedValue([
      { targetType: 'SERVICE', targetId: 'svc-1', status: 'UP' },
      { targetType: 'SERVER', targetId: 'srv-1', status: 'DOWN' },
    ]);

    const res = await request(app).get('/metrics');
    const body = res.text;

    expect(body).toContain('homelab_services_total{status="RUNNING"} 3');
    expect(body).toContain('homelab_services_total{status="STOPPED"} 1');
    expect(body).toContain('homelab_servers_total 2');
    expect(body).toContain('homelab_jobs_total{status="COMPLETED"} 7');
    expect(body).toContain('homelab_jobs_active 1');
    expect(body).toContain('homelab_backups_total{type="POSTGRES_DUMP",status="COMPLETED"} 4');
    expect(body).toContain('homelab_backup_last_success_timestamp 1789473600');
    expect(body).toContain('homelab_http_requests_total{method="GET"} 10');
    expect(body).toContain(
      'homelab_health_check_status{target_type="SERVICE",target_id="svc-1"} 1'
    );
    expect(body).toContain('homelab_health_check_status{target_type="SERVER",target_id="srv-1"} 0');
    expect(body).toContain('homelab_api_info{version="1.0.0"');
  });

  it('caches the rendered body for the TTL window', async () => {
    services.groupBy.mockResolvedValue([]);
    servers.count.mockResolvedValue(0);
    jobs.groupBy.mockResolvedValue([]);
    jobs.count.mockResolvedValue(0);
    backups.groupBy.mockResolvedValue([]);

    await request(app).get('/metrics');
    await request(app).get('/metrics');

    expect(services.groupBy).toHaveBeenCalledTimes(1);
  });
});
