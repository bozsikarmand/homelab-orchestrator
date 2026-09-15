import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express, { Router } from 'express';

vi.mock('../../../middleware/rbac.js', () => ({
  requireOrg: () => (_req: any, _res: any, next: any) => next(),
  requireServiceAccess: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../../../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../services/config.js', () => ({
  decryptAsync: vi.fn(),
  getConfigService: vi.fn(),
  ConfigService: class {},
}));

vi.mock('../../../services/secrets-manager.js', () => ({
  getSecretsManager: vi.fn(),
}));

vi.mock('../../../providers/registry.js', () => ({
  createProvider: vi.fn(),
}));

vi.mock('../../../services/license.js', () => ({
  checkPlanLimit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../lib/queue.js', () => ({
  jobQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../../../services/service-logs.js', () => ({
  listLogTargets: vi.fn(),
  getServiceLogs: vi.fn(),
  sshExecOnService: vi.fn(),
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, readFileSync: vi.fn(), unlinkSync: vi.fn() };
});

vi.mock('ssh2', () => ({
  Client: vi.fn(function () {
    return {};
  }),
}));

const repoMock = (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]));

// hoisted copy for use inside vi.mock factories
const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../../../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findUnique', 'findMany', 'update', 'count', 'create', 'delete']),
}));
vi.mock('../../../repositories/server.js', () => ({
  serverRepository: repoMockH(['findUnique', 'findMany', 'update']),
}));
vi.mock('../../../repositories/orgMember.js', () => ({
  orgMemberRepository: repoMockH(['findUnique']),
}));
vi.mock('../../../repositories/job.js', () => ({
  jobRepository: repoMockH(['create', 'findMany', 'findUnique']),
}));
vi.mock('../../../repositories/healthCheckResult.js', () => ({
  healthCheckResultRepository: repoMockH(['findMany', 'create']),
}));
vi.mock('../../../repositories/gitBuildStatus.js', () => ({
  gitBuildStatusRepository: repoMockH(['findMany', 'create', 'update']),
}));
vi.mock('../../../repositories/configDriftReport.js', () => ({
  configDriftReportRepository: repoMockH(['findMany', 'create']),
}));
vi.mock('../../../repositories/serviceSlo.js', () => ({
  serviceSloRepository: repoMockH(['findUnique', 'upsert']),
}));
vi.mock('../../../repositories/vulnerabilityReport.js', () => ({
  vulnerabilityReportRepository: repoMockH(['findMany', 'create']),
}));
vi.mock('../../../repositories/tfStateSnapshot.js', () => ({
  tfStateSnapshotRepository: repoMockH(['findMany', 'create', 'update']),
}));
vi.mock('../../../repositories/serviceMeshPolicy.js', () => ({
  serviceMeshPolicyRepository: repoMockH(['findUnique', 'upsert']),
}));
vi.mock('../../../repositories/serviceVersion.js', () => ({
  serviceVersionRepository: repoMockH(['findMany', 'create']),
}));
vi.mock('../../../repositories/serviceCredentialVersion.js', () => ({
  serviceCredentialVersionRepository: repoMockH(['findMany', 'create']),
}));

import { serviceRepository } from '../../../repositories/service.js';
import { jobRepository } from '../../../repositories/job.js';
import { healthCheckResultRepository } from '../../../repositories/healthCheckResult.js';
import { gitBuildStatusRepository } from '../../../repositories/gitBuildStatus.js';
import { configDriftReportRepository } from '../../../repositories/configDriftReport.js';
import { serviceSloRepository } from '../../../repositories/serviceSlo.js';
import { vulnerabilityReportRepository } from '../../../repositories/vulnerabilityReport.js';
import { tfStateSnapshotRepository } from '../../../repositories/tfStateSnapshot.js';
import { serviceMeshPolicyRepository } from '../../../repositories/serviceMeshPolicy.js';
import { jobQueue } from '../../../lib/queue.js';
import { createProvider } from '../../../providers/registry.js';
import {
  listLogTargets,
  getServiceLogs,
  sshExecOnService,
} from '../../../services/service-logs.js';

import { errorHandler } from '../../../middleware/error.js';
import { registerOpsRoutes } from './ops.js';
import { registerOverviewRoutes } from './overview.js';
import { registerTfstateRoutes } from './tfstate.js';

const svc = serviceRepository as any;
const jobs = jobRepository as any;
const health = healthCheckResultRepository as any;
const builds = gitBuildStatusRepository as any;
const drift = configDriftReportRepository as any;
const slo = serviceSloRepository as any;
const vulns = vulnerabilityReportRepository as any;
const tfState = tfStateSnapshotRepository as any;
const mesh = serviceMeshPolicyRepository as any;
const queueAdd = jobQueue.add as any;
const createProv = createProvider as any;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN' };
    next();
  });
  const core = Router({ mergeParams: false });
  registerOpsRoutes(core as any);
  registerOverviewRoutes(core as any);
  registerTfstateRoutes(core as any);
  app.use('/', core);
  // The real handler maps AppError -> statusCode and ZodError -> 400
  app.use(errorHandler as any);
  return app;
}

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  app = buildApp();
  jobs.create.mockResolvedValue({ id: 'job-1' });
});

describe('service core ops routes', () => {
  it('PATCH /:id/cost updates cost fields', async () => {
    svc.update.mockResolvedValue({ id: 'svc-1', monthlyCost: 12.5, costCurrency: 'EUR' });
    const res = await request(app)
      .patch('/svc-1/cost')
      .send({ monthlyCost: 12.5, costCurrency: 'EUR' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 'svc-1', monthlyCost: 12.5, costCurrency: 'EUR' });
  });

  it('PATCH /:id/cost rejects invalid bodies', async () => {
    const res = await request(app)
      .patch('/svc-1/cost')
      .send({ monthlyCost: -1, costCurrency: 'EUR' });
    expect(res.status).toBe(400);
  });

  it('PATCH /:id/dependencies dedupes and drops self-dependencies', async () => {
    svc.findUnique.mockResolvedValue({ orgId: 'org-1' });
    svc.count.mockResolvedValue(2);
    svc.update.mockResolvedValue({ id: 'svc-1', dependsOn: ['a', 'b'] });

    const res = await request(app)
      .patch('/svc-1/dependencies')
      .send({ dependsOn: ['a', 'b', 'a', 'svc-1'] });

    expect(res.status).toBe(200);
    expect(svc.update).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { dependsOn: ['a', 'b'] },
    });
  });

  it('PATCH /:id/dependencies rejects unknown IDs in the org', async () => {
    svc.findUnique.mockResolvedValue({ orgId: 'org-1' });
    svc.count.mockResolvedValue(1);
    const res = await request(app)
      .patch('/svc-1/dependencies')
      .send({ dependsOn: ['a', 'b'] });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/invalid/i);
  });

  it('PATCH /:id/maintenance toggles the flag', async () => {
    svc.update.mockResolvedValue({ id: 'svc-1', maintenanceMode: true });
    const res = await request(app).patch('/svc-1/maintenance').send({ enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.maintenanceMode).toBe(true);
  });

  it('PUT /:id/resources rejects services without a VM', async () => {
    svc.findUnique.mockResolvedValue({ id: 'svc-1', vmId: null });
    const res = await request(app).put('/svc-1/resources').send({ cores: 4 });
    expect(res.status).toBe(400);
  });

  it('PUT /:id/resources resizes the VM through the provider', async () => {
    const updateVM = vi.fn().mockResolvedValue(undefined);
    const disconnect = vi.fn();
    createProv.mockReturnValue({ updateVM, disconnect });
    svc.findUnique.mockResolvedValue({
      id: 'svc-1',
      vmId: 100,
      server: { provider: { type: 'PROXMOX', credentials: {} } },
    });

    const res = await request(app).put('/svc-1/resources').send({ cores: 4, memory: 4096 });

    expect(res.status).toBe(200);
    expect(updateVM).toHaveBeenCalledWith('100', { cores: 4, memory: 4096 });
    expect(disconnect).toHaveBeenCalled();
  });

  it('GET /:id/logs/targets and /:id/logs proxy the log service', async () => {
    (listLogTargets as any).mockResolvedValue([{ name: 'app' }]);
    (getServiceLogs as any).mockResolvedValue(['line1']);

    const targets = await request(app).get('/svc-1/logs/targets');
    expect(targets.status).toBe(200);
    expect(targets.body.targets).toEqual([{ name: 'app' }]);

    const logs = await request(app).get('/svc-1/logs?source=docker&target=app&lines=50');
    expect(logs.status).toBe(200);
    expect(logs.body.lines).toEqual(['line1']);
    expect(getServiceLogs).toHaveBeenCalledWith('svc-1', {
      source: 'docker',
      target: 'app',
      lines: 50,
    });
  });

  it('GET /:id/metrics parses docker stats output', async () => {
    (sshExecOnService as any).mockResolvedValue({
      stdout: '{"Name":"app","CPUPerc":"12.5%","MemUsage":"1GiB / 4GiB","MemPerc":"25%"}\n',
    });
    const res = await request(app).get('/svc-1/metrics');
    expect(res.status).toBe(200);
    expect(res.body.containers).toEqual([
      { name: 'app', cpuPct: 12.5, memUsage: '1GiB / 4GiB', memPct: 25 },
    ]);
  });
});

describe('service core overview routes', () => {
  it('GET /:id/builds lists recent builds', async () => {
    builds.findMany.mockResolvedValue([{ id: 'b1' }]);
    const res = await request(app).get('/svc-1/builds');
    expect(res.status).toBe(200);
    expect(res.body.builds).toEqual([{ id: 'b1' }]);
  });

  it('POST /:id/builds creates a build record', async () => {
    builds.create.mockResolvedValue({ id: 'b1', status: 'SUCCESS' });
    const res = await request(app)
      .post('/svc-1/builds')
      .send({ commitSha: 'abc', status: 'SUCCESS' });
    expect(res.status).toBe(201);
    expect(builds.create).toHaveBeenCalledWith({
      data: { serviceId: 'svc-1', commitSha: 'abc', status: 'SUCCESS' },
    });
  });

  it('PATCH /:id/builds/:buildId stamps completedAt on terminal statuses', async () => {
    builds.update.mockResolvedValue({ id: 'b1', status: 'SUCCESS' });
    const res = await request(app).patch('/svc-1/builds/b1').send({ status: 'SUCCESS' });
    expect(res.status).toBe(200);
    expect(builds.update).toHaveBeenCalledWith({
      where: { id: 'b1' },
      data: expect.objectContaining({ status: 'SUCCESS', completedAt: expect.any(Date) }),
    });
  });

  it('POST /:id/drift queues a config drift scan', async () => {
    svc.findUnique.mockResolvedValue({ orgId: 'org-1', serverId: 'srv-1' });
    const res = await request(app).post('/svc-1/drift').send({});
    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith(
      'config-drift-scan',
      { jobId: 'job-1', serviceId: 'svc-1' },
      { attempts: 1 }
    );
  });

  it('GET /:id/slo computes availability from health results', async () => {
    slo.findUnique.mockResolvedValue({ targetAvailability: 99.9, lookbackDays: 30 });
    health.findMany.mockResolvedValue([
      { status: 'UP', latencyMs: 100 },
      { status: 'UP', latencyMs: 200 },
      { status: 'DOWN', latencyMs: null },
    ]);
    const res = await request(app).get('/svc-1/slo');
    expect(res.status).toBe(200);
    expect(res.body.sli).toEqual(
      expect.objectContaining({ availability: 66.67, totalChecks: 3, up: 2 })
    );
  });

  it('PUT /:id/slo upserts the SLO target', async () => {
    svc.findUnique.mockResolvedValue({ orgId: 'org-1' });
    slo.upsert.mockResolvedValue({ serviceId: 'svc-1', targetAvailability: 99.95 });
    const res = await request(app).put('/svc-1/slo').send({ targetAvailability: 99.95 });
    expect(res.status).toBe(200);
    expect(slo.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { serviceId: 'svc-1' },
        create: { serviceId: 'svc-1', targetAvailability: 99.95 },
      })
    );
  });

  it('POST /:id/vulnerabilities queues a scan', async () => {
    svc.findUnique.mockResolvedValue({ orgId: 'org-1', serverId: 'srv-1' });
    const res = await request(app).post('/svc-1/vulnerabilities').send({});
    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith(
      'vulnerability-scan',
      { jobId: 'job-1', serviceId: 'svc-1' },
      { attempts: 1 }
    );
  });
});

describe('service core tfstate routes', () => {
  it('GET /:id/tf-state lists snapshots', async () => {
    tfState.findMany.mockResolvedValue([{ id: 'snap-1', locked: false }]);
    const res = await request(app).get('/svc-1/tf-state');
    expect(res.status).toBe(200);
    expect(res.body.snapshots).toEqual([{ id: 'snap-1', locked: false }]);
  });

  it('POST /:id/tf-state snapshots the state path', async () => {
    svc.findUnique.mockResolvedValue({ tfStatePath: '/ws/svc-1.tfstate' });
    tfState.create.mockResolvedValue({ id: 'snap-1' });
    const res = await request(app).post('/svc-1/tf-state').send({});
    expect(res.status).toBe(201);
    expect(tfState.create).toHaveBeenCalledWith({
      data: {
        serviceId: 'svc-1',
        stateJson: JSON.stringify({ path: '/ws/svc-1.tfstate', note: 'snapshot' }),
        locked: false,
      },
    });
  });

  it('locks and unlocks snapshots', async () => {
    tfState.update.mockResolvedValue({ id: 'snap-1', locked: true });
    const lock = await request(app).post('/svc-1/tf-state/snap-1/lock').send({});
    expect(lock.status).toBe(200);
    expect(tfState.update).toHaveBeenCalledWith({
      where: { id: 'snap-1' },
      data: expect.objectContaining({ locked: true, lockedById: 'user-1' }),
    });

    await request(app).post('/svc-1/tf-state/snap-1/unlock').send({});
    expect(tfState.update).toHaveBeenLastCalledWith({
      where: { id: 'snap-1' },
      data: { locked: false, lockedAt: null, lockedById: null },
    });
  });

  it('GET /:id/mesh-policy returns the policy', async () => {
    mesh.findUnique.mockResolvedValue({ serviceId: 'svc-1', mtls: true });
    const res = await request(app).get('/svc-1/mesh-policy');
    expect(res.status).toBe(200);
    expect(res.body.policy).toEqual({ serviceId: 'svc-1', mtls: true });
  });

  it('PATCH /:id/health-check updates the probes', async () => {
    svc.update.mockResolvedValue({
      id: 'svc-1',
      healthCheckPath: '/healthz',
      healthCheckPort: 8080,
    });
    const res = await request(app)
      .patch('/svc-1/health-check')
      .send({ healthCheckPath: '/healthz', healthCheckPort: 8080 });
    expect(res.status).toBe(200);
    expect(res.body.service.healthCheckPath).toBe('/healthz');
  });

  it('POST /:id/migrate queues a db migration with the default command', async () => {
    svc.findUnique.mockResolvedValue({ orgId: 'org-1', serverId: 'srv-1' });
    const res = await request(app).post('/svc-1/migrate').send({});
    expect(res.status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith(
      'db-migration',
      { jobId: 'job-1', serviceId: 'svc-1', command: 'migrate' },
      { attempts: 1 }
    );
  });

  it('PATCH /:id/autoscale stores scaling bounds', async () => {
    svc.update.mockResolvedValue({ id: 'svc-1', autoScaleEnabled: true, autoScaleMaxReplicas: 5 });
    const res = await request(app)
      .patch('/svc-1/autoscale')
      .send({ autoScaleEnabled: true, autoScaleMaxReplicas: 5, autoScaleCpuThreshold: 80 });
    expect(res.status).toBe(200);
    expect(res.body.service.autoScaleMaxReplicas).toBe(5);
  });

  it('POST /org/:orgId/deploy-chain deploys in dependency order', async () => {
    svc.findMany.mockResolvedValue([
      { id: 'db', name: 'db', status: 'RUNNING', dependsOn: [], catalogSlug: 'postgres' },
      { id: 'app', name: 'app', status: 'RUNNING', dependsOn: ['db'], catalogSlug: 'app' },
    ]);
    const res = await request(app).post('/org/org-1/deploy-chain').send({});
    expect(res.status).toBe(200);
    expect(queueAdd.mock.calls.map((c: any[]) => c[0])).toEqual([
      'deploy-service',
      'deploy-service',
    ]);
    expect(queueAdd.mock.calls[0][1].serviceId).toBe('db');
    expect(queueAdd.mock.calls[1][1].serviceId).toBe('app');
  });

  it('POST /org/:orgId/deploy-chain rejects dependency cycles', async () => {
    svc.findMany.mockResolvedValue([
      { id: 'a', name: 'a', status: 'RUNNING', dependsOn: ['b'], catalogSlug: 'x' },
      { id: 'b', name: 'b', status: 'RUNNING', dependsOn: ['a'], catalogSlug: 'x' },
    ]);
    const res = await request(app).post('/org/org-1/deploy-chain').send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('DEPENDENCY_CYCLE');
  });
});

describe('POST /:id/sync — VM config from Proxmox', () => {
  it('requires a VM-backed service', async () => {
    svc.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).post('/svc-1/sync').send({})).status).toBe(404);

    svc.findUnique.mockResolvedValue({ id: 'svc-1', vmId: null });
    expect((await request(app).post('/svc-1/sync').send({})).status).toBe(400);
  });

  it('snapshots the live VM config into service outputs', async () => {
    const getVM = vi.fn().mockResolvedValue({
      status: 'running',
      config: {
        cores: 4,
        sockets: 1,
        memory: 8192,
        disks: [
          { id: 'scsi0', size: 32 },
          { id: 'scsi1', size: 100 },
        ],
      },
    });
    const getVMIP = vi.fn().mockResolvedValue('10.0.0.99');
    const disconnect = vi.fn();
    createProv.mockReturnValue({ getVM, getVMIP, disconnect });
    svc.findUnique.mockResolvedValue({
      id: 'svc-1',
      vmId: 100,
      ipAddress: '10.0.0.5',
      outputs: { app_port_host: 10000 },
      server: { provider: { type: 'PROXMOX', credentials: { endpoint: 'x' } } },
    });
    svc.update.mockResolvedValue({});

    const res = await request(app).post('/svc-1/sync').send({});

    expect(res.status).toBe(200);
    expect(res.body.vmConfig).toEqual(
      expect.objectContaining({ cores: 4, memory: 8192, status: 'running', ipAddress: '10.0.0.99' })
    );
    expect(svc.update).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: {
        ipAddress: '10.0.0.99',
        outputs: {
          app_port_host: 10000,
          _vmConfig: {
            cores: 4,
            memory: 8192,
            disks: [
              { id: 'scsi0', size: 32 },
              { id: 'scsi1', size: 100 },
            ],
            status: 'running',
          },
        },
      },
    });
    expect(disconnect).toHaveBeenCalled();
  });

  it('keeps the stored IP when the VM reports none', async () => {
    const getVM = vi.fn().mockResolvedValue({
      status: 'stopped',
      config: { cores: 2, sockets: 1, memory: 4096, disks: [] },
    });
    createProv.mockReturnValue({
      getVM,
      getVMIP: vi.fn().mockResolvedValue(null),
      disconnect: vi.fn(),
    });
    svc.findUnique.mockResolvedValue({
      id: 'svc-1',
      vmId: 101,
      ipAddress: '10.0.0.5',
      outputs: {},
      server: { provider: { type: 'PROXMOX', credentials: {} } },
    });
    svc.update.mockResolvedValue({});

    const res = await request(app).post('/svc-1/sync').send({});

    expect(res.status).toBe(200);
    // no IP reported -> the stored address is left untouched (key absent)
    const updateData = svc.update.mock.calls[0][0].data;
    expect(updateData).not.toHaveProperty('ipAddress');
    expect(updateData.outputs._vmConfig.status).toBe('stopped');
  });
});
