import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: true };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/rbac.js', () => ({
  requireOrg: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../lib/prisma.js', () => ({
  prisma: { $queryRaw: vi.fn() },
}));

const queueAddMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('../lib/queue.js', () => ({
  jobQueue: { add: queueAddMock },
}));

vi.mock('../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/config.js', () => ({
  getConfigService: vi.fn(() => ({ getOrgDomain: vi.fn().mockResolvedValue('example.com') })),
  decryptAsync: vi.fn(),
  ConfigService: class {},
}));

vi.mock('../services/monitor.js', () => ({
  MonitorService: class {
    async collectAll() {
      return [];
    }
  },
}));

const tlsMock = vi.hoisted(() => ({
  connect: vi.fn(),
}));

vi.mock('tls', () => ({ default: tlsMock }));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/alert.js', () => ({
  alertRepository: repoMockH(['findMany', 'count', 'update', 'create']),
}));
vi.mock('../repositories/alertRule.js', () => ({
  alertRuleRepository: repoMockH(['findMany', 'create', 'update', 'delete']),
}));
vi.mock('../repositories/ctLogMonitor.js', () => ({
  ctLogMonitorRepository: repoMockH(['findMany', 'create', 'update', 'delete']),
}));
vi.mock('../repositories/firewallRule.js', () => ({
  firewallRuleRepository: repoMockH(['findMany', 'create', 'update', 'delete']),
}));
vi.mock('../repositories/healthCheckResult.js', () => ({
  healthCheckResultRepository: repoMockH(['findMany', 'create']),
}));
vi.mock('../repositories/incident.js', () => ({
  incidentRepository: repoMockH(['findMany', 'create', 'update']),
}));
vi.mock('../repositories/job.js', () => ({ jobRepository: repoMockH(['create', 'findMany']) }));
vi.mock('../repositories/maintenanceWindow.js', () => ({
  maintenanceWindowRepository: repoMockH(['findMany', 'create', 'update', 'delete']),
}));
vi.mock('../repositories/organization.js', () => ({
  organizationRepository: repoMockH(['findMany', 'findUnique', 'update']),
}));
vi.mock('../repositories/securityScan.js', () => ({
  securityScanRepository: repoMockH(['findMany', 'create']),
}));
vi.mock('../repositories/server.js', () => ({
  serverRepository: repoMockH(['findMany', 'update']),
}));
vi.mock('../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findMany', 'findUnique', 'update']),
}));

import { prisma } from '../lib/prisma.js';
import { alertRepository } from '../repositories/alert.js';
import { alertRuleRepository } from '../repositories/alertRule.js';
import { healthCheckResultRepository } from '../repositories/healthCheckResult.js';
import { incidentRepository } from '../repositories/incident.js';
import { firewallRuleRepository } from '../repositories/firewallRule.js';
import { maintenanceWindowRepository } from '../repositories/maintenanceWindow.js';
import { organizationRepository } from '../repositories/organization.js';
import { serviceRepository } from '../repositories/service.js';
import { securityScanRepository } from '../repositories/securityScan.js';
import { jobRepository } from '../repositories/job.js';
import { errorHandler } from '../middleware/error.js';
import { monitoringRouter } from './monitoring.js';

const queryRaw = prisma.$queryRaw as unknown as ReturnType<typeof vi.fn>;
const alerts = alertRepository as any;
const rules = alertRuleRepository as any;
const health = healthCheckResultRepository as any;
const incidents = incidentRepository as any;
const firewall = firewallRuleRepository as any;
const windows = maintenanceWindowRepository as any;
const orgs = organizationRepository as any;
const services = serviceRepository as any;
const scans = securityScanRepository as any;
const jobRepo = jobRepository as any;
const queueAdd = queueAddMock;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/monitoring', monitoringRouter);
  app.use(errorHandler as any);
  return app;
}

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  tlsMock.connect.mockReset();
  jobRepo.create.mockResolvedValue({ id: 'job-1' });
  app = buildApp();
});

describe('monitoring routes', () => {
  it('GET /health returns the latest check per target', async () => {
    queryRaw.mockResolvedValue([{ targetType: 'SERVICE', targetId: 'svc-1', status: 'UP' }]);
    const res = await request(app).get('/monitoring/health');
    expect(res.status).toBe(200);
    expect(res.body.health).toHaveLength(1);
  });

  it('GET /health/:targetType/:targetId caps the history limit at 1000', async () => {
    health.findMany.mockResolvedValue([]);
    await request(app).get('/monitoring/health/SERVICE/svc-1?limit=5000');
    expect(health.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 1000 }));
  });

  it('GET /resources builds per-server percentage series', async () => {
    health.findMany.mockResolvedValue([
      {
        targetId: 'srv-1',
        targetName: 'pve',
        metadata: { cpuUsage: 0.5, memoryUsage: 0.25, diskUsage: 0.6 },
        checkedAt: new Date('2026-09-15T12:00:00Z'),
      },
    ]);
    const res = await request(app).get('/monitoring/resources?hours=48');
    expect(res.status).toBe(200);
    expect(res.body.hours).toBe(48);
    expect(res.body.servers['srv-1'].data[0]).toEqual({
      time: '2026-09-15T12:00:00.000Z',
      cpu: 50,
      memory: 25,
      disk: 60,
    });
  });

  it('GET /summary aggregates status, resources, queue and alerts', async () => {
    queryRaw.mockResolvedValue([
      {
        targetType: 'SERVICE',
        targetId: 'svc-1',
        targetName: 'app',
        status: 'UP',
        metadata: null,
        checkedAt: new Date(),
      },
      {
        targetType: 'SERVER',
        targetId: 'srv-1',
        targetName: 'pve',
        status: 'UP',
        metadata: { cpuUsage: 0.4, memoryUsage: 0.8, diskUsage: 0.5 },
        checkedAt: new Date(),
      },
      {
        targetType: 'QUEUE',
        targetId: null,
        targetName: 'Job Queue',
        status: 'UP',
        metadata: { waiting: 2, active: 1, failed: 0, depth: 2 },
        checkedAt: new Date(),
      },
      {
        targetType: 'BACKUP',
        targetId: 'POSTGRES_DUMP',
        targetName: 'Backup: POSTGRES_DUMP',
        status: 'UP',
        metadata: { ageHours: 5 },
        checkedAt: new Date(),
      },
    ]);
    alerts.count.mockResolvedValueOnce(3).mockResolvedValueOnce(1);

    const res = await request(app).get('/monitoring/summary');

    expect(res.status).toBe(200);
    expect(res.body.overall).toBe('HEALTHY');
    expect(res.body.services).toEqual({ total: 1, up: 1, down: 0, degraded: 0 });
    expect(res.body.servers.avgCpu).toBeCloseTo(0.4);
    expect(res.body.queue.depth).toBe(2);
    expect(res.body.backups.POSTGRES_DUMP).toEqual({ ageHours: 5 });
    expect(res.body.alerts).toEqual({ firing: 3, acknowledged: 1 });
  });

  it('GET /summary reports UNHEALTHY when any target is down', async () => {
    queryRaw.mockResolvedValue([
      {
        targetType: 'SERVICE',
        targetId: 'svc-1',
        targetName: 'app',
        status: 'DOWN',
        metadata: null,
        checkedAt: new Date(),
      },
    ]);
    alerts.count.mockResolvedValue(0);
    const res = await request(app).get('/monitoring/summary');
    expect(res.body.overall).toBe('UNHEALTHY');
  });

  it('GET /alerts filters by status and acknowledges', async () => {
    alerts.findMany.mockResolvedValue([{ id: 'a1' }]);
    const list = await request(app).get('/monitoring/alerts?status=FIRING');
    expect(list.status).toBe(200);
    expect(alerts.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'FIRING' } })
    );

    alerts.update.mockResolvedValue({ id: 'a1', status: 'ACKNOWLEDGED' });
    const ack = await request(app).post('/monitoring/alerts/a1/acknowledge').send({});
    expect(ack.status).toBe(200);
    expect(alerts.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'ACKNOWLEDGED', acknowledgedBy: 'user-1' }),
      })
    );
  });

  it('manages alert rules: list, update, create, delete', async () => {
    rules.findMany.mockResolvedValue([{ id: 'r1' }]);
    expect((await request(app).get('/monitoring/rules')).body.rules).toHaveLength(1);

    rules.update.mockResolvedValue({ id: 'r1', enabled: false });
    const upd = await request(app)
      .put('/monitoring/rules/r1')
      .send({ enabled: false, threshold: 90 });
    expect(upd.status).toBe(200);

    rules.create.mockResolvedValue({ id: 'r2' });
    const created = await request(app).post('/monitoring/rules').send({
      name: 'CPU',
      targetType: 'SERVER',
      metric: 'cpu',
      operator: 'GT',
      threshold: 90,
      severity: 'WARNING',
    });
    expect(created.status).toBe(201);
    expect(rules.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'CPU', cooldownMinutes: 60, channels: ['in_app'] }),
    });

    const del = await request(app).delete('/monitoring/rules/r2');
    expect(del.status).toBe(200);
    expect(rules.delete).toHaveBeenCalledWith({ where: { id: 'r2' } });
  });

  it('POST /rules rejects incomplete rules with 400', async () => {
    const res = await request(app)
      .post('/monitoring/rules')
      .send({ name: 'x', targetType: 'SERVER' });
    expect(res.status).toBe(400);
  });

  it('GET /ssl probes certificates for public hostnames', async () => {
    orgs.findMany.mockResolvedValue([{ id: 'org-1' }, { id: 'org-2' }]);
    services.findMany.mockResolvedValue([
      {
        id: 'svc-1',
        name: 'custom',
        catalogSlug: 'app',
        orgId: 'org-1',
        config: { hostname: 'app.example.com' },
      },
      { id: 'svc-2', name: 'plain', catalogSlug: 'grafana', orgId: 'org-1', config: {} },
      {
        id: 'svc-3',
        name: 'nodomain',
        catalogSlug: 'app',
        orgId: 'org-2',
        config: { hostname: 'localhost' },
      },
    ]);
    tlsMock.connect.mockImplementation((opts: any, cb: () => void) => {
      const socket = {
        end: vi.fn(),
        destroy: vi.fn(),
        on: vi.fn(),
        getPeerCertificate: vi.fn(() => ({
          valid_to: new Date(Date.now() + 60 * 86400000).toUTCString(),
          issuer: { O: 'Lets Encrypt' },
        })),
      };
      queueMicrotask(cb);
      return socket;
    });

    const res = await request(app).get('/monitoring/ssl');

    expect(res.status).toBe(200);
    // every service resolves to a dotted hostname: explicit, derived from
    // the custom name + org domain, or catalogSlug + org domain
    expect(res.body.checks).toHaveLength(3);
    expect(res.body.checks[0]).toEqual(
      expect.objectContaining({ host: 'app.example.com', issuer: 'Lets Encrypt', error: null })
    );
    expect(res.body.checks[1].host).toBe('grafana.example.com');
    expect(res.body.checks[2].host).toBe('localhost.example.com');
  });

  it('manages firewall rules and incidents', async () => {
    firewall.findMany.mockResolvedValue([]);
    expect((await request(app).get('/monitoring/firewall-rules/org-1')).status).toBe(200);

    firewall.create.mockResolvedValue({ id: 'f1' });
    const created = await request(app).post('/monitoring/firewall-rules/org-1').send({
      name: 'web',
      direction: 'INGRESS',
      source: 'any',
      destination: '10.0.0.5',
      port: '443',
      action: 'ALLOW',
    });
    expect(created.status).toBe(201);
    expect(firewall.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ orgId: 'org-1', protocol: 'tcp' }),
    });

    firewall.update.mockResolvedValue({ id: 'f1' });
    expect(
      (await request(app).put('/monitoring/firewall-rules/org-1/f1').send({ action: 'DENY' }))
        .status
    ).toBe(200);

    incidents.findMany.mockResolvedValue([]);
    expect((await request(app).get('/monitoring/incidents/org-1')).status).toBe(200);

    incidents.create.mockResolvedValue({ id: 'i1' });
    const incident = await request(app)
      .post('/monitoring/incidents/org-1')
      .send({
        title: 'DB failover',
        severity: 'HIGH',
        timeline: [{ timestamp: '2026-09-15T10:00:00Z', event: 'Detected' }],
      });
    expect(incident.status).toBe(201);
    expect(incidents.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ orgId: 'org-1', status: 'OPEN', resolvedAt: undefined }),
    });

    incidents.update.mockResolvedValue({ id: 'i1', status: 'RESOLVED' });
    const resolved = await request(app)
      .put('/monitoring/incidents/org-1/i1')
      .send({ status: 'RESOLVED' });
    expect(resolved.status).toBe(200);
    expect(incidents.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'RESOLVED', resolvedAt: expect.any(Date) }),
      })
    );
  });

  it('manages maintenance windows', async () => {
    windows.findMany.mockResolvedValue([]);
    expect((await request(app).get('/monitoring/maintenance-windows/org-1')).status).toBe(200);

    windows.create.mockResolvedValue({ id: 'w1' });
    const created = await request(app).post('/monitoring/maintenance-windows/org-1').send({
      name: 'patching',
      startsAt: '2026-09-20T01:00:00Z',
      endsAt: '2026-09-20T03:00:00Z',
    });
    expect(created.status).toBe(201);
    expect(windows.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-1',
        recurring: false,
        startsAt: new Date('2026-09-20T01:00:00Z'),
      }),
    });

    windows.update.mockResolvedValue({ id: 'w1', enabled: false });
    expect(
      (await request(app).put('/monitoring/maintenance-windows/org-1/w1').send({ enabled: false }))
        .status
    ).toBe(200);
  });
});

describe('security scans and firewall updates', () => {
  it('lists recent scans for the org', async () => {
    scans.findMany.mockResolvedValue([{ id: 'scan-1' }]);
    const res = await request(app).get('/monitoring/security-scans/org-1');
    expect(res.status).toBe(200);
    expect(res.body.scans).toHaveLength(1);
    expect(scans.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: 'org-1' } })
    );
  });

  it('POST /security-scan queues a scan job', async () => {
    const res = await request(app)
      .post('/monitoring/security-scan')
      .send({ orgId: 'org-1', serviceId: 'svc-1', target: 'container' });
    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith('security-scan', {
      jobId: 'job-1',
      orgId: 'org-1',
      serviceId: 'svc-1',
      target: 'container',
    });
  });

  it('PUT firewall-rules updates the rule', async () => {
    firewall.update.mockResolvedValue({ id: 'f1', action: 'DENY' });
    const res = await request(app)
      .put('/monitoring/firewall-rules/org-1/f1')
      .send({ action: 'DENY', protocol: 'udp' });
    expect(res.status).toBe(200);
    expect(firewall.update).toHaveBeenCalledWith({
      where: { id: 'f1' },
      data: { action: 'DENY', protocol: 'udp' },
    });
  });

  it('PUT firewall-rules rejects invalid enums', async () => {
    const res = await request(app)
      .put('/monitoring/firewall-rules/org-1/f1')
      .send({ action: 'MAYBE' });
    expect(res.status).toBe(400);
  });
});
