import { configDriftReportRepository } from '../../repositories/configDriftReport.js';
import { gitBuildStatusRepository } from '../../repositories/gitBuildStatus.js';
import { healthCheckResultRepository } from '../../repositories/healthCheckResult.js';
import { jobRepository } from '../../repositories/job.js';
import { orgMemberRepository } from '../../repositories/orgMember.js';
import { serverRepository } from '../../repositories/server.js';
import { serviceRepository } from '../../repositories/service.js';
import { serviceCredentialVersionRepository } from '../../repositories/serviceCredentialVersion.js';
import { serviceMemberRepository } from '../../repositories/serviceMember.js';
import { serviceMeshPolicyRepository } from '../../repositories/serviceMeshPolicy.js';
import { serviceSloRepository } from '../../repositories/serviceSlo.js';
import { serviceTaskRepository } from '../../repositories/serviceTask.js';
import { serviceVersionRepository } from '../../repositories/serviceVersion.js';
import { tfStateSnapshotRepository } from '../../repositories/tfStateSnapshot.js';
import { vulnerabilityReportRepository } from '../../repositories/vulnerabilityReport.js';
import { Router } from 'express';
import { z } from 'zod';
import { jobQueue } from '../../lib/queue.js';
import { parsePagination } from '../../lib/pagination.js';
import { requireOrg, requireServiceAccess } from '../../middleware/rbac.js';
import { AppError } from '../../middleware/error.js';
import { auditRequest } from '../../services/audit.js';
import { decrypt } from '../../services/config.js';
import { getOpenBaoClient } from '../../services/openbao.js';
import { createProvider } from '../../providers/registry.js';
import multer from 'multer';
import { readFileSync, unlinkSync } from 'fs';
import { Client as SSHClient } from 'ssh2';

const upload = multer({ dest: '/tmp/uploads/', limits: { fileSize: 100 * 1024 * 1024 } }); // 100MB max

export const coreRouter: Router = Router();

const deployServiceSchema = z.object({
  serverId: z.string(),
  catalogSlug: z.string().min(1),
  name: z.string().min(1).max(100),
  config: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .default({}),
});

// Dependency graph for org
coreRouter.get('/org/:orgId/graph', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    // Cap graph result size to protect memory and response time; the frontend
    // can paginate or request follow-up pages if needed.
    const { limit } = parsePagination(req.query as { limit?: string; offset?: string }, {
      limit: 500,
      maxLimit: 1000,
    });
    const services = await serviceRepository.findMany({
      where: { orgId },
      select: { id: true, name: true, catalogSlug: true, status: true, dependsOn: true },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    const nodes = services.map((s) => ({
      id: s.id,
      name: s.name,
      catalogSlug: s.catalogSlug,
      status: s.status,
    }));
    const edges: { from: string; to: string }[] = [];
    const serviceIds = new Set(services.map((s) => s.id));
    for (const s of services) {
      for (const depId of s.dependsOn) {
        if (serviceIds.has(depId)) edges.push({ from: depId, to: s.id });
      }
    }

    const { order, cycle } = topoSort(services, edges);

    res.json({ nodes, edges, order: cycle ? null : order, cycle, pagination: { limit } });
  } catch (err) {
    next(err);
  }
});

function topoSort(
  services: Array<{ id: string; dependsOn: string[] }>,
  edges: { from: string; to: string }[]
) {
  const inDegree = new Map<string, number>();
  for (const s of services) inDegree.set(s.id, 0);
  for (const e of edges) inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
  const queue = services.filter((s) => (inDegree.get(s.id) || 0) === 0).map((s) => s.id);
  const order: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of edges.filter((e) => e.from === id)) {
      const next = (inDegree.get(e.to) || 0) - 1;
      inDegree.set(e.to, next);
      if (next === 0) queue.push(e.to);
    }
  }
  return { order, cycle: order.length !== services.length };
}

// Service credential version history
coreRouter.get(
  '/:id/credentials/versions',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;
      const versions = await serviceCredentialVersionRepository.findMany({
        where: { serviceId },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true, createdAt: true, createdById: true },
      });
      res.json({ versions });
    } catch (err) {
      next(err);
    }
  }
);

coreRouter.post(
  '/:id/credentials/versions',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;
      const service = await serviceRepository.findUnique({
        where: { id: serviceId },
        select: { credentials: true },
      });
      if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

      const version = await serviceCredentialVersionRepository.create({
        data: {
          serviceId,
          value: service.credentials || '',
          createdById: req.user!.userId,
        },
      });

      await auditRequest(req, {
        action: 'SERVICE_UPDATED',
        resource: 'service',
        resourceId: serviceId,
        details: { credentialVersionSaved: version.id },
      });

      res.status(201).json({ version });
    } catch (err) {
      next(err);
    }
  }
);

coreRouter.post(
  '/:id/credentials/versions/:versionId/restore',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;
      const versionId = (req.params as Record<string, string>).versionId;
      const version = await serviceCredentialVersionRepository.findUnique({
        where: { id: versionId },
      });
      if (!version || version.serviceId !== serviceId)
        throw new AppError(404, 'Version not found', 'NOT_FOUND');

      await serviceRepository.update({
        where: { id: serviceId },
        data: { credentials: version.value },
      });

      await auditRequest(req, {
        action: 'SERVICE_UPDATED',
        resource: 'service',
        resourceId: serviceId,
        details: { credentialVersionRestored: versionId },
      });

      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  }
);

// Git build statuses for a service
coreRouter.get('/:id/builds', requireServiceAccess('VIEWER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const builds = await gitBuildStatusRepository.findMany({
      where: { serviceId },
      orderBy: { startedAt: 'desc' },
      take: 20,
    });
    res.json({ builds });
  } catch (err) {
    next(err);
  }
});

coreRouter.post('/:id/builds', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const body = z
      .object({
        commitSha: z.string().min(1),
        branch: z.string().optional(),
        status: z.enum(['PENDING', 'RUNNING', 'SUCCESS', 'FAILURE', 'CANCELLED']),
        logUrl: z.string().url().optional(),
      })
      .parse(req.body);

    const build = await gitBuildStatusRepository.create({
      data: { serviceId, ...body },
    });

    await auditRequest(req, {
      action: 'SERVICE_DEPLOYED',
      resource: 'service',
      resourceId: serviceId,
      details: { build: build.id, commitSha: body.commitSha, status: body.status },
    });

    res.status(201).json({ build });
  } catch (err) {
    next(err);
  }
});

coreRouter.patch('/:id/builds/:buildId', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const buildId = (req.params as Record<string, string>).buildId;
    const body = z
      .object({
        status: z.enum(['PENDING', 'RUNNING', 'SUCCESS', 'FAILURE', 'CANCELLED']).optional(),
        logUrl: z.string().url().optional(),
        completedAt: z.string().datetime().optional(),
      })
      .parse(req.body);

    const data: Record<string, unknown> = { ...body };
    if (body.completedAt) data.completedAt = new Date(body.completedAt);
    if (body.status === 'SUCCESS' || body.status === 'FAILURE' || body.status === 'CANCELLED') {
      data.completedAt = data.completedAt || new Date();
    }

    const build = await gitBuildStatusRepository.update({
      where: { id: buildId },
      data,
    });

    res.json({ build });
  } catch (err) {
    next(err);
  }
});

// Configuration drift detection for a service
coreRouter.get('/:id/drift', requireServiceAccess('VIEWER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const reports = await configDriftReportRepository.findMany({
      where: { serviceId },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    res.json({ reports });
  } catch (err) {
    next(err);
  }
});

coreRouter.post('/:id/drift', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { orgId: true, serverId: true, config: true },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

    const job = await jobRepository.create({
      data: {
        orgId: service.orgId,
        type: 'SECURITY_SCAN',
        serviceId,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('config-drift-scan', { jobId: job.id, serviceId }, { attempts: 1 });

    res.json({ jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// SLO / SLI tracking for a service
coreRouter.get('/:id/slo', requireServiceAccess('VIEWER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const slo = await serviceSloRepository.findUnique({ where: { serviceId } });

    const lookbackDays = slo?.lookbackDays ?? 30;
    const since = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000);
    const results = await healthCheckResultRepository.findMany({
      where: { targetId: serviceId, targetType: 'SERVICE', checkedAt: { gte: since } },
      select: { status: true, latencyMs: true, checkedAt: true },
    });

    const total = results.length || 1;
    const up = results.filter((r) => r.status === 'UP').length;
    const availability = (up / total) * 100;
    const latencies = results.map((r) => r.latencyMs ?? 0).filter((l) => l > 0);
    const avgLatency = latencies.length
      ? latencies.reduce((a, b) => a + b, 0) / latencies.length
      : 0;
    const p95Latency = latencies.length
      ? latencies.sort((a, b) => a - b)[Math.floor(latencies.length * 0.95)]
      : 0;

    res.json({
      slo,
      sli: {
        availability: Math.round(availability * 100) / 100,
        avgLatency: Math.round(avgLatency),
        p95Latency: Math.round(p95Latency),
        totalChecks: results.length,
        up,
      },
    });
  } catch (err) {
    next(err);
  }
});

coreRouter.put('/:id/slo', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const body = z
      .object({
        targetAvailability: z.number().min(0).max(100).optional(),
        targetLatencyMs: z.number().int().min(1).optional().nullable(),
        lookbackDays: z.number().int().min(1).optional(),
      })
      .parse(req.body);

    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { orgId: true },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

    const slo = await serviceSloRepository.upsert({
      where: { serviceId },
      create: { serviceId, ...body },
      update: body,
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { slo: body },
    });

    res.json({ slo });
  } catch (err) {
    next(err);
  }
});

// Vulnerability reports for a service
coreRouter.get('/:id/vulnerabilities', requireServiceAccess('VIEWER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const reports = await vulnerabilityReportRepository.findMany({
      where: { serviceId },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    res.json({ reports });
  } catch (err) {
    next(err);
  }
});

coreRouter.post('/:id/vulnerabilities', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { orgId: true, serverId: true },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

    const job = await jobRepository.create({
      data: {
        orgId: service.orgId,
        type: 'SECURITY_SCAN',
        serviceId,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('vulnerability-scan', { jobId: job.id, serviceId }, { attempts: 1 });

    res.json({ jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// Terraform state snapshots for a service
coreRouter.get('/:id/tf-state', requireServiceAccess('VIEWER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const snapshots = await tfStateSnapshotRepository.findMany({
      where: { serviceId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, createdAt: true, locked: true, lockedAt: true, lockedById: true },
    });
    res.json({ snapshots });
  } catch (err) {
    next(err);
  }
});

coreRouter.post('/:id/tf-state', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { tfStatePath: true },
    });
    const stateJson = service?.tfStatePath
      ? JSON.stringify({ path: service.tfStatePath, note: 'snapshot' })
      : '{}';

    const snapshot = await tfStateSnapshotRepository.create({
      data: { serviceId, stateJson, locked: false },
    });

    res.status(201).json({ snapshot });
  } catch (err) {
    next(err);
  }
});

coreRouter.post(
  '/:id/tf-state/:snapshotId/lock',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const snapshotId = (req.params as Record<string, string>).snapshotId;
      const snapshot = await tfStateSnapshotRepository.update({
        where: { id: snapshotId },
        data: { locked: true, lockedAt: new Date(), lockedById: req.user!.userId },
      });
      res.json({ snapshot });
    } catch (err) {
      next(err);
    }
  }
);

coreRouter.post(
  '/:id/tf-state/:snapshotId/unlock',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const snapshotId = (req.params as Record<string, string>).snapshotId;
      const snapshot = await tfStateSnapshotRepository.update({
        where: { id: snapshotId },
        data: { locked: false, lockedAt: null, lockedById: null },
      });
      res.json({ snapshot });
    } catch (err) {
      next(err);
    }
  }
);

// Service mesh / mTLS policy for a service
coreRouter.get('/:id/mesh-policy', requireServiceAccess('VIEWER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const policy = await serviceMeshPolicyRepository.findUnique({ where: { serviceId } });
    res.json({ policy });
  } catch (err) {
    next(err);
  }
});

coreRouter.put('/:id/mesh-policy', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { orgId: true },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

    const body = z
      .object({
        mtlsEnabled: z.boolean().optional(),
        ingressEnabled: z.boolean().optional(),
        allowedServices: z.array(z.string()).optional(),
      })
      .parse(req.body);

    const policy = await serviceMeshPolicyRepository.upsert({
      where: { serviceId },
      create: { orgId: service.orgId, serviceId, ...body },
      update: body,
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { meshPolicy: body },
    });

    res.json({ policy });
  } catch (err) {
    next(err);
  }
});

// Update deployment mode and active color for blue/green deployments
coreRouter.patch('/:id/deployment', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const body = z
      .object({
        deploymentMode: z.enum(['standard', 'blue-green', 'canary']).optional(),
        activeColor: z.enum(['blue', 'green']).optional().nullable(),
        canaryWeight: z.number().int().min(0).max(100).optional().nullable(),
      })
      .parse(req.body);

    const service = await serviceRepository.update({
      where: { id: serviceId },
      data: body,
      select: { id: true, deploymentMode: true, activeColor: true, canaryWeight: true },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { deployment: body },
    });

    res.json({ service });
  } catch (err) {
    next(err);
  }
});

coreRouter.post('/:id/switch-color', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { activeColor: true, deploymentMode: true },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.deploymentMode !== 'blue-green')
      throw new AppError(400, 'Service is not in blue-green mode', 'INVALID_STATUS');

    const newColor = service.activeColor === 'blue' ? 'green' : 'blue';
    const updated = await serviceRepository.update({
      where: { id: serviceId },
      data: { activeColor: newColor },
      select: { id: true, activeColor: true },
    });

    await auditRequest(req, {
      action: 'SERVICE_DEPLOYED',
      resource: 'service',
      resourceId: serviceId,
      details: { switchedColor: newColor },
    });

    res.json({ service: updated });
  } catch (err) {
    next(err);
  }
});

// Update custom health check endpoint for a service
coreRouter.patch('/:id/health-check', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const body = z
      .object({
        healthCheckPath: z.string().min(1).optional(),
        healthCheckPort: z.number().int().min(1).max(65535).optional().nullable(),
      })
      .parse(req.body);

    const service = await serviceRepository.update({
      where: { id: serviceId },
      data: {
        healthCheckPath: body.healthCheckPath,
        healthCheckPort: body.healthCheckPort === null ? null : body.healthCheckPort,
      },
      select: { id: true, healthCheckPath: true, healthCheckPort: true },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { healthCheck: body },
    });

    res.json({ service });
  } catch (err) {
    next(err);
  }
});

// Trigger database migration job for a service
coreRouter.post('/:id/migrate', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { orgId: true, serverId: true },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

    const body = z.object({ command: z.string().min(1).default('migrate') }).parse(req.body);

    const job = await jobRepository.create({
      data: {
        orgId: service.orgId,
        type: 'DB_MIGRATION',
        serviceId,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add(
      'db-migration',
      { jobId: job.id, serviceId, command: body.command },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'SERVICE_DEPLOYED',
      resource: 'service',
      resourceId: serviceId,
      details: { dbMigration: true, command: body.command },
    });

    res.json({ success: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// Update auto-scaling configuration for a service
coreRouter.patch('/:id/autoscale', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const body = z
      .object({
        autoScaleEnabled: z.boolean().optional(),
        autoScaleMinReplicas: z.number().int().min(1).optional(),
        autoScaleMaxReplicas: z.number().int().min(1).optional(),
        autoScaleCpuThreshold: z.number().min(0).max(100).optional(),
        autoScaleMemoryThreshold: z.number().min(0).max(100).optional(),
      })
      .parse(req.body);

    const service = await serviceRepository.update({
      where: { id: serviceId },
      data: body,
      select: {
        id: true,
        autoScaleEnabled: true,
        autoScaleMinReplicas: true,
        autoScaleMaxReplicas: true,
        autoScaleCpuThreshold: true,
        autoScaleMemoryThreshold: true,
      },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { autoscale: body },
    });

    res.json({ service });
  } catch (err) {
    next(err);
  }
});

// Deploy all org services in dependency order
coreRouter.post('/org/:orgId/deploy-chain', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const services = await serviceRepository.findMany({
      where: { orgId },
      select: { id: true, name: true, status: true, dependsOn: true, catalogSlug: true },
    });

    const serviceIds = new Set(services.map((s) => s.id));
    const edges: { from: string; to: string }[] = [];
    for (const s of services) {
      for (const depId of s.dependsOn) {
        if (serviceIds.has(depId)) edges.push({ from: depId, to: s.id });
      }
    }

    const { order, cycle } = topoSort(services, edges);
    if (cycle) throw new AppError(400, 'Dependency cycle detected', 'DEPENDENCY_CYCLE');

    const jobs: string[] = [];
    for (const serviceId of order) {
      const service = services.find((s) => s.id === serviceId);
      const job = await jobRepository.create({
        data: {
          orgId,
          type: 'DEPLOY_SERVICE',
          serviceId,
          triggeredById: req.user!.userId,
        },
      });
      await jobQueue.add(
        'deploy-service',
        { jobId: job.id, serviceId, catalogSlug: service?.catalogSlug },
        { attempts: 1 }
      );
      jobs.push(job.id);
    }

    await auditRequest(req, {
      action: 'SERVICE_DEPLOYED',
      resource: 'service',
      details: { deployChain: true, count: jobs.length },
    });

    res.json({ success: true, jobIds: jobs, order });
  } catch (err) {
    next(err);
  }
});

// List service config versions
coreRouter.get('/:id/versions', requireServiceAccess('VIEWER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const versions = await serviceVersionRepository.findMany({
      where: { serviceId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, createdAt: true, createdById: true, config: true },
    });
    res.json({ versions });
  } catch (err) {
    next(err);
  }
});

// Snapshot current service config as a version
coreRouter.post('/:id/versions', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { config: true },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

    const version = await serviceVersionRepository.create({
      data: {
        serviceId,
        config: service.config as any,
        createdById: req.user!.userId,
      },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { versionCreated: version.id },
    });

    res.json({ id: version.id, createdAt: version.createdAt });
  } catch (err) {
    next(err);
  }
});

// Rollback service to a previous version and redeploy
coreRouter.post(
  '/:id/rollback/:versionId',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;
      const versionId = (req.params as Record<string, string>).versionId;

      const [service, version] = await Promise.all([
        serviceRepository.findUnique({ where: { id: serviceId } }),
        serviceVersionRepository.findFirst({ where: { id: versionId, serviceId } }),
      ]);

      if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
      if (!version) throw new AppError(404, 'Version not found', 'NOT_FOUND');

      await serviceRepository.update({
        where: { id: serviceId },
        data: { config: version.config as any },
      });

      const job = await jobRepository.create({
        data: {
          orgId: service.orgId,
          type: 'DEPLOY_SERVICE',
          serviceId,
          triggeredById: req.user!.userId,
        },
      });

      await jobQueue.add('deploy-service', {
        jobId: job.id,
        serviceId,
        catalogSlug: service.catalogSlug,
      });

      await auditRequest(req, {
        action: 'SERVICE_DEPLOYED',
        resource: 'service',
        resourceId: serviceId,
        details: { rollbackToVersion: versionId },
      });

      res.json({ success: true, jobId: job.id });
    } catch (err) {
      next(err);
    }
  }
);

// Update service tags
coreRouter.patch('/:id/tags', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const schema = z.object({ tags: z.array(z.string().max(50)) });
    const { tags } = schema.parse(req.body);

    const service = await serviceRepository.update({
      where: { id: serviceId },
      data: { tags: tags.map((t) => t.trim().toLowerCase()).filter(Boolean) },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { tags: service.tags },
    });

    res.json({ id: service.id, tags: service.tags });
  } catch (err) {
    next(err);
  }
});

// List services for org
coreRouter.get('/org/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const { serverId } = req.query;

    const where: Record<string, unknown> = { orgId };
    if (serverId) where.serverId = serverId;
    if (req.query.tag) {
      where.tags = { has: String(req.query.tag).toLowerCase() };
    }

    const services = await serviceRepository.findMany({
      where,
      include: {
        server: { select: { id: true, name: true, ipAddress: true } },
        jobs: {
          where: { status: { in: ['PENDING', 'RUNNING'] } },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, status: true, type: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const result = services.map((s) => ({
      ...s,
      activeJobId: s.jobs[0]?.id ?? null,
      jobs: undefined,
    }));

    res.json({ services: result });
  } catch (err) {
    next(err);
  }
});

// Get single service
coreRouter.get('/:id', requireServiceAccess('VIEWER'), async (req, res, next) => {
  try {
    const service = await serviceRepository.findUnique({
      where: { id: (req.params as Record<string, string>).id },
      include: {
        server: true,
        jobs: { take: 10, orderBy: { createdAt: 'desc' } },
      },
    });

    if (!service) {
      throw new AppError(404, 'Service not found', 'NOT_FOUND');
    }

    res.json({ service });
  } catch (err) {
    next(err);
  }
});

// Deploy new service
coreRouter.post('/org/:orgId', requireOrg('MEMBER'), async (req, res, next) => {
  try {
    const data = deployServiceSchema.parse(req.body);
    const orgId = (req.params as Record<string, string>).orgId;

    const member = await orgMemberRepository.findUnique({
      where: { orgId_userId: { orgId, userId: req.user!.userId } },
    });

    if (!member || !['OWNER', 'ADMIN', 'MEMBER'].includes(member.role)) {
      throw new AppError(403, 'Insufficient permissions', 'FORBIDDEN');
    }

    const server = await serverRepository.findUnique({
      where: { id: data.serverId },
    });

    if (!server || server.orgId !== orgId) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    if (server.status !== 'READY' && server.status !== 'CONNECTED') {
      throw new AppError(400, 'Server not ready for deployments', 'SERVER_NOT_READY');
    }

    const existingDeploy = await serviceRepository.findFirst({
      where: {
        orgId,
        catalogSlug: data.catalogSlug,
        status: { in: ['PENDING', 'DEPLOYING'] },
      },
    });
    if (existingDeploy) {
      throw new AppError(
        409,
        'A deployment for this service is already in progress',
        'DEPLOY_IN_PROGRESS'
      );
    }

    const service = await serviceRepository.create({
      data: {
        orgId,
        serverId: data.serverId,
        catalogSlug: data.catalogSlug,
        name: data.name,
        config: data.config as any,
        status: 'PENDING',
      },
    });

    const job = await jobRepository.create({
      data: {
        type: 'DEPLOY_SERVICE',
        orgId,
        serviceId: service.id,
        serverId: data.serverId,
        triggeredById: req.user!.userId,
        payload: { config: data.config } as any,
      },
    });

    await jobQueue.add(
      'deploy-service',
      {
        jobId: job.id,
        serviceId: service.id,
        serverId: data.serverId,
        catalogSlug: data.catalogSlug,
        config: data.config,
      },
      { attempts: 1 }
    );

    await serviceRepository.update({
      where: { id: service.id },
      data: { status: 'DEPLOYING' },
    });

    await auditRequest(req, {
      action: 'SERVICE_DEPLOYED',
      resource: 'service',
      resourceId: service.id,
      details: { catalogSlug: data.catalogSlug, name: data.name },
    });

    res.status(201).json({ service, job });
  } catch (err) {
    next(err);
  }
});

// Get service credentials (encrypted, admin only)
coreRouter.get('/:id/credentials', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { credentials: true, secretsBackend: true, catalogSlug: true },
    });

    if (!service) {
      throw new AppError(404, 'Service not found', 'NOT_FOUND');
    }

    let credentials: Record<string, any> | null = null;
    const isOpenBaoService = service.catalogSlug === 'openbao';

    if (isOpenBaoService && service.credentials) {
      credentials = JSON.parse(decrypt(service.credentials));
    } else {
      const bao = await getOpenBaoClient();
      if (!bao) {
        res.json({ credentials: null, backend: 'openbao', error: 'OpenBao not configured' });
        return;
      }
      const secrets = await bao.readServiceSecrets(service.catalogSlug, serviceId);
      if (secrets) {
        const configSecrets: Record<string, string> = {};
        const postDeploySecrets: Record<string, any> = {};
        for (const [k, v] of Object.entries(secrets)) {
          if (k.startsWith('_postdeploy_')) {
            const key = k.replace('_postdeploy_', '');
            try {
              postDeploySecrets[key] = JSON.parse(v);
            } catch {
              postDeploySecrets[key] = v;
            }
          } else {
            configSecrets[k] = v;
          }
        }
        credentials = { ...postDeploySecrets, _passwords: configSecrets };
      }
    }

    if (!credentials) {
      res.json({ credentials: null, backend: isOpenBaoService ? 'local' : 'openbao' });
      return;
    }

    await auditRequest(req, {
      action: 'CREDENTIALS_VIEWED',
      resource: 'service',
      resourceId: serviceId,
    });

    res.json({ credentials, backend: service.secretsBackend });
  } catch (err) {
    next(err);
  }
});

// Destroy service
coreRouter.delete('/:id', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) {
      throw new AppError(404, 'Service not found', 'NOT_FOUND');
    }

    if (service.status === 'RUNNING') {
      throw new AppError(400, 'Service is running. Stop it before destroying.', 'SERVICE_RUNNING');
    }

    const job = await jobRepository.create({
      data: {
        type: 'DESTROY_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: {},
      },
    });

    await jobQueue.add(
      'destroy-service',
      {
        jobId: job.id,
        serviceId: service.id,
      },
      { attempts: 1 }
    );

    await serviceRepository.update({
      where: { id: service.id },
      data: { status: 'DESTROYING' },
    });

    await auditRequest(req, {
      action: 'SERVICE_DESTROYED',
      resource: 'service',
      resourceId: service.id,
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Start service
coreRouter.post('/:id/start', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.status !== 'STOPPED')
      throw new AppError(400, 'Service is not stopped', 'INVALID_STATUS');

    const job = await jobRepository.create({
      data: {
        type: 'START_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('start-service', { jobId: job.id, serviceId: service.id });

    await auditRequest(req, {
      action: 'SERVICE_STARTED',
      resource: 'service',
      resourceId: service.id,
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Stop service
coreRouter.post('/:id/stop', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.status !== 'RUNNING')
      throw new AppError(400, 'Service is not running', 'INVALID_STATUS');

    const job = await jobRepository.create({
      data: {
        type: 'STOP_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('stop-service', { jobId: job.id, serviceId: service.id });

    await auditRequest(req, {
      action: 'SERVICE_STOPPED',
      resource: 'service',
      resourceId: service.id,
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Rotate credentials for a service
coreRouter.post(
  '/:id/rotate-credentials',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;

      const service = await serviceRepository.findUnique({ where: { id: serviceId } });
      if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
      if (service.status !== 'RUNNING')
        throw new AppError(400, 'Service must be running', 'INVALID_STATUS');

      const job = await jobRepository.create({
        data: {
          type: 'ROTATE_CREDENTIALS',
          orgId: service.orgId,
          serviceId: service.id,
          serverId: service.serverId,
          triggeredById: req.user!.userId,
        },
      });

      await jobQueue.add('rotate-credentials', { jobId: job.id, serviceId: service.id });

      await auditRequest(req, {
        action: 'CREDENTIALS_ROTATED',
        resource: 'service',
        resourceId: service.id,
      });

      res.json({ job });
    } catch (err) {
      next(err);
    }
  }
);

// Deploy (redeploy) an existing service
coreRouter.post('/:id/deploy', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

    const job = await jobRepository.create({
      data: {
        type: 'DEPLOY_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('deploy-service', {
      jobId: job.id,
      serviceId: service.id,
      orgId: service.orgId,
    });

    await auditRequest(req, {
      action: 'SERVICE_DEPLOYED',
      resource: 'service',
      resourceId: service.id,
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Restart service
coreRouter.post('/:id/restart', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

    const job = await jobRepository.create({
      data: {
        type: 'RESTART_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('restart-service', { jobId: job.id, serviceId: service.id });

    await auditRequest(req, {
      action: 'SERVICE_RESTARTED',
      resource: 'service',
      resourceId: service.id,
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Bulk service actions (start, stop, restart, destroy)
const bulkActionSchema = z.object({
  ids: z.array(z.string()).min(1),
  action: z.enum(['start', 'stop', 'restart', 'destroy']),
});

coreRouter.post('/org/:orgId/bulk-action', requireOrg('MEMBER'), async (req, res, next) => {
  try {
    const { ids, action } = bulkActionSchema.parse(req.body);
    const orgId = (req.params as Record<string, string>).orgId;

    const services = await serviceRepository.findMany({
      where: { id: { in: ids }, orgId },
    });

    if (services.length === 0) throw new AppError(404, 'No matching services found', 'NOT_FOUND');

    const jobTypeMap: Record<string, string> = {
      start: 'start-service',
      stop: 'stop-service',
      restart: 'restart-service',
      destroy: 'destroy-service',
    };
    const auditActionMap = {
      start: 'SERVICE_STARTED',
      stop: 'SERVICE_STOPPED',
      restart: 'SERVICE_RESTARTED',
      destroy: 'SERVICE_DESTROYED',
    } as const;
    const prismaJobTypeMap: Record<
      string,
      'START_SERVICE' | 'STOP_SERVICE' | 'RESTART_SERVICE' | 'DESTROY_SERVICE'
    > = {
      start: 'START_SERVICE',
      stop: 'STOP_SERVICE',
      restart: 'RESTART_SERVICE',
      destroy: 'DESTROY_SERVICE',
    };

    const results: { serviceId: string; jobId: string }[] = [];
    for (const service of services) {
      const job = await jobRepository.create({
        data: {
          type: prismaJobTypeMap[action],
          orgId,
          serviceId: service.id,
          serverId: service.serverId,
          triggeredById: req.user!.userId,
        },
      });
      await jobQueue.add(jobTypeMap[action], { jobId: job.id, serviceId: service.id });
      results.push({ serviceId: service.id, jobId: job.id });
    }

    await auditRequest(req, {
      action: auditActionMap[action],
      resource: 'service',
      resourceId: results.map((r) => r.serviceId).join(','),
      details: { count: results.length },
    });

    res.json({ queued: results.length, jobs: results });
  } catch (err) {
    next(err);
  }
});

// List service members
coreRouter.get('/:id/members', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const members = await serviceMemberRepository.findMany({
      where: { serviceId },
      include: { user: { select: { id: true, email: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ members });
  } catch (err) {
    next(err);
  }
});

// Add or update service member
coreRouter.put('/:id/members', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const schema = z.object({ userId: z.string(), role: z.enum(['VIEWER', 'MEMBER', 'ADMIN']) });
    const { userId, role } = schema.parse(req.body);

    const member = await serviceMemberRepository.upsert({
      where: { serviceId_userId: { serviceId, userId } },
      create: { serviceId, userId, role },
      update: { role },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { memberUpdated: userId, role },
    });

    res.json(member);
  } catch (err) {
    next(err);
  }
});

// Remove service member
coreRouter.delete('/:id/members/:userId', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const userId = (req.params as Record<string, string>).userId;

    await serviceMemberRepository.deleteMany({ where: { serviceId, userId } });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { memberRemoved: userId },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Update service cost
coreRouter.patch('/:id/cost', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const schema = z.object({
      monthlyCost: z.number().min(0),
      costCurrency: z.string().min(1).max(3),
    });
    const { monthlyCost, costCurrency } = schema.parse(req.body);

    const service = await serviceRepository.update({
      where: { id: serviceId },
      data: { monthlyCost, costCurrency },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { monthlyCost, costCurrency },
    });

    res.json({
      id: service.id,
      monthlyCost: service.monthlyCost,
      costCurrency: service.costCurrency,
    });
  } catch (err) {
    next(err);
  }
});

// Update service dependencies
coreRouter.patch('/:id/dependencies', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const schema = z.object({ dependsOn: z.array(z.string()) });
    const { dependsOn } = schema.parse(req.body);

    // Prevent self-dependency and ensure all IDs exist in the same org
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { orgId: true },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

    const ids = [...new Set(dependsOn)].filter((id) => id !== serviceId);
    if (ids.length > 0) {
      const existing = await serviceRepository.count({
        where: { id: { in: ids }, orgId: service.orgId },
      });
      if (existing !== ids.length)
        throw new AppError(400, 'One or more dependency IDs are invalid', 'INVALID_DEPENDENCIES');
    }

    const updated = await serviceRepository.update({
      where: { id: serviceId },
      data: { dependsOn: ids },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { dependsOn: ids },
    });

    res.json({ id: updated.id, dependsOn: updated.dependsOn });
  } catch (err) {
    next(err);
  }
});

// Toggle maintenance mode for a service
coreRouter.patch('/:id/maintenance', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const schema = z.object({ enabled: z.boolean() });
    const { enabled } = schema.parse(req.body);

    const service = await serviceRepository.update({
      where: { id: serviceId },
      data: { maintenanceMode: enabled },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { maintenanceMode: enabled },
    });

    res.json({ id: service.id, maintenanceMode: service.maintenanceMode });
  } catch (err) {
    next(err);
  }
});

// Update VM resources (CPU, RAM, disk)
coreRouter.put('/:id/resources', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const schema = z.object({
      cores: z.number().min(1).max(32).optional(),
      memory: z.number().min(512).max(65536).optional(),
      diskSize: z.number().min(10).max(2000).optional(),
    });
    const config = schema.parse(req.body);

    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      include: { server: { include: { provider: true } } },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!service.vmId) throw new AppError(400, 'Service has no VM', 'NO_VM');

    const infra = createProvider(
      service.server.provider.type,
      service.server.provider.credentials as Record<string, unknown>
    );

    await infra.updateVM(String(service.vmId), config);
    infra.disconnect();

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: config,
    });

    res.json({ success: true, updated: config });
  } catch (err) {
    next(err);
  }
});

// Sync VM config from Proxmox
coreRouter.post('/:id/sync', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      include: { server: { include: { provider: true } } },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!service.vmId) throw new AppError(400, 'Service has no VM', 'NO_VM');

    const infra = createProvider(
      service.server.provider.type,
      service.server.provider.credentials as Record<string, unknown>
    );

    const vm = await infra.getVM(String(service.vmId));
    const ip = await infra.getVMIP(String(service.vmId));
    infra.disconnect();

    const updateData: Record<string, unknown> = {};
    if (ip && ip !== service.ipAddress) updateData.ipAddress = ip;

    const currentOutputs = (service.outputs as Record<string, unknown>) || {};
    updateData.outputs = {
      ...currentOutputs,
      _vmConfig: {
        cores: vm.config.cores,
        memory: vm.config.memory,
        disks: vm.config.disks.map((d) => ({ id: d.id, size: d.size })),
        status: vm.status,
      },
    };

    await serviceRepository.update({ where: { id: serviceId }, data: updateData });

    res.json({
      vmConfig: {
        cores: vm.config.cores,
        sockets: vm.config.sockets,
        memory: vm.config.memory,
        disks: vm.config.disks,
        status: vm.status,
        ipAddress: ip,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Upload file to service VM
coreRouter.post(
  '/:id/upload',
  requireServiceAccess('ADMIN'),
  upload.single('file'),
  async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;
      const file = req.file;
      if (!file) throw new AppError(400, 'No file uploaded', 'NO_FILE');

      const service = await serviceRepository.findUnique({
        where: { id: serviceId },
        include: { server: { include: { provider: true } } },
      });
      if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
      if (!service.ipAddress) throw new AppError(400, 'Service has no IP address', 'NO_IP');

      const creds = service.server.provider.credentials as Record<string, unknown>;
      const jumpHost = creds.sshJumpHost as string | undefined;
      const sshKeyPath = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
      const privateKey = readFileSync(sshKeyPath);

      const dataPath =
        service.catalogSlug === 'game-server' ? '/opt/game-server/data' : '/opt/service-data';
      const isZip = file.originalname.endsWith('.zip');
      const isTarGz = file.originalname.endsWith('.tar.gz') || file.originalname.endsWith('.tgz');

      if (!isZip && !isTarGz) {
        try {
          unlinkSync(file.path);
        } catch {
          /* cleanup */
        }
        throw new AppError(400, 'Only .zip and .tar.gz files are supported', 'INVALID_FORMAT');
      }

      const fileData = readFileSync(file.path);
      const magic = fileData.subarray(0, 4);
      const isValidZip = isZip && magic[0] === 0x50 && magic[1] === 0x4b;
      const isValidGzip = isTarGz && magic[0] === 0x1f && magic[1] === 0x8b;
      if (!isValidZip && !isValidGzip) {
        try {
          unlinkSync(file.path);
        } catch {
          /* cleanup */
        }
        throw new AppError(
          400,
          'Invalid file format — file header does not match extension',
          'INVALID_FORMAT'
        );
      }

      await new Promise<void>((resolve, reject) => {
        const doUpload = (client: SSHClient) => {
          client.sftp((err, sftp) => {
            if (err) {
              client.end();
              reject(err);
              return;
            }

            const remotePath = `/tmp/upload-${Date.now()}${isZip ? '.zip' : '.tar.gz'}`;
            const ws = sftp.createWriteStream(remotePath);
            ws.on('close', () => {
              const extractCmd = isZip
                ? `cd ${dataPath} && sudo unzip -o -j ${remotePath} -d ${dataPath} && sudo rm ${remotePath}`
                : `cd ${dataPath} && sudo tar xzf ${remotePath} --no-absolute-filenames && sudo rm ${remotePath}`;

              client.exec(extractCmd, (err2, stream) => {
                if (err2) {
                  client.end();
                  reject(err2);
                  return;
                }
                stream.on('close', (code: number) => {
                  client.exec('systemctl --user restart game-server', (err3, stream2) => {
                    if (err3) {
                      client.end();
                      reject(err3);
                      return;
                    }
                    stream2.on('close', () => {
                      client.end();
                      resolve();
                    });
                  });
                });
                stream.stderr.on('data', () => {});
              });
            });
            ws.on('error', (e: Error) => {
              client.end();
              reject(e);
            });
            ws.end(fileData);
          });
        };

        const targetClient = new SSHClient();
        const connectOpts: any = {
          host: service.ipAddress,
          port: 22,
          username: 'deploy',
          privateKey,
          readyTimeout: 30000,
        };

        if (jumpHost) {
          const bastion = new SSHClient();
          bastion.on('ready', () => {
            bastion.forwardOut('127.0.0.1', 0, service.ipAddress!, 22, (err, stream) => {
              if (err) {
                bastion.end();
                reject(err);
                return;
              }
              targetClient.on('ready', () => doUpload(targetClient));
              targetClient.on('error', (e) => {
                bastion.end();
                reject(e);
              });
              targetClient.connect({
                ...connectOpts,
                host: undefined,
                port: undefined,
                sock: stream,
              });
            });
          });
          bastion.on('error', reject);
          const bastionUser = (creds.sshUsername as string) || 'root';
          bastion.connect({
            host: jumpHost.replace(/.*@/, ''),
            port: 22,
            username: bastionUser,
            privateKey,
            readyTimeout: 15000,
          });
          targetClient.on('close', () => bastion.end());
        } else {
          targetClient.on('ready', () => doUpload(targetClient));
          targetClient.on('error', reject);
          targetClient.connect(connectOpts);
        }
      });

      try {
        unlinkSync(file.path);
      } catch {}

      await auditRequest(req, {
        action: 'SERVICE_UPDATED',
        resource: 'service',
        resourceId: service.id,
        details: { upload: file.originalname, size: file.size },
      });

      res.json({ success: true, filename: file.originalname, size: file.size });
    } catch (err) {
      if (req.file?.path)
        try {
          unlinkSync(req.file.path);
        } catch {}
      next(err);
    }
  }
);

// --- Generic service logs (docker containers / journald on the service VM) ---

// GET /:id/logs/targets — list available log targets
coreRouter.get('/:id/logs/targets', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const { listLogTargets } = await import('../../services/service-logs.js');
    const targets = await listLogTargets((req.params as Record<string, string>).id);
    res.json({ targets });
  } catch (err) {
    next(err);
  }
});

const logsQuerySchema = z.object({
  source: z.enum(['docker', 'journald', 'podman']),
  target: z.string().min(1).max(200),
  lines: z.coerce.number().int().min(1).max(2000).optional().default(200),
});

// GET /:id/logs?source&target&lines — tail a log target
coreRouter.get('/:id/logs', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const query = logsQuerySchema.parse(req.query);
    const { getServiceLogs } = await import('../../services/service-logs.js');
    const lines = await getServiceLogs((req.params as Record<string, string>).id, query);
    res.json({ lines });
  } catch (err) {
    next(err);
  }
});

// GET /:id/metrics — live per-container resource usage (docker stats on the
// service VM). Returns an empty list when the VM has no docker.
coreRouter.get('/:id/metrics', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const { sshExecOnService } = await import('../../services/service-logs.js');
    const serviceId = (req.params as Record<string, string>).id;

    const result = await sshExecOnService(
      serviceId,
      `command -v docker >/dev/null 2>&1 && docker stats --no-stream --format '{{json .}}' 2>/dev/null || true`,
      { timeout: 20000 }
    );

    const containers = result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        try {
          const obj = JSON.parse(line);
          return {
            name: obj.Name as string,
            cpuPct: parseFloat(String(obj.CPUPerc).replace('%', '')) || 0,
            memUsage: String(obj.MemUsage ?? ''),
            memPct: parseFloat(String(obj.MemPerc).replace('%', '')) || 0,
          };
        } catch {
          return null;
        }
      })
      .filter((c) => c !== null);

    res.json({ containers });
  } catch (err) {
    next(err);
  }
});

// --- Scheduled per-service tasks (cron-driven SSH commands) ---

const CRON_PATTERN = /^(\S+\s+){4}\S+$/;

const taskSchema = z.object({
  name: z.string().min(1).max(100),
  command: z.string().min(1).max(2000),
  cronExpression: z.string().regex(CRON_PATTERN, 'Invalid cron expression (5 fields expected)'),
  enabled: z.boolean().optional().default(true),
});

const taskUpdateSchema = taskSchema.partial();

// GET /:id/tasks
coreRouter.get('/:id/tasks', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const tasks = await serviceTaskRepository.findMany({
      where: { serviceId: (req.params as Record<string, string>).id },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ tasks });
  } catch (err) {
    next(err);
  }
});

// POST /:id/tasks
coreRouter.post('/:id/tasks', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const data = taskSchema.parse(req.body);

    const task = await serviceTaskRepository.create({
      data: { serviceId, ...data },
    });

    if (task.enabled) {
      const { registerServiceTask } = await import('../../jobs/service-task-registry.js');
      await registerServiceTask(task);
    }

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { operation: 'service_task_create', taskName: task.name, cron: task.cronExpression },
    });

    res.status(201).json({ task });
  } catch (err) {
    next(err);
  }
});

// PATCH /:id/tasks/:taskId
coreRouter.patch('/:id/tasks/:taskId', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;
    const data = taskUpdateSchema.parse(req.body);

    const existing = await serviceTaskRepository.findUnique({ where: { id: params.taskId } });
    if (!existing || existing.serviceId !== params.id) {
      throw new AppError(404, 'Task not found', 'NOT_FOUND');
    }

    const task = await serviceTaskRepository.update({
      where: { id: existing.id },
      data,
    });

    // Re-register the repeatable job to match the new state
    const { registerServiceTask, unregisterServiceTask } =
      await import('../../jobs/service-task-registry.js');
    await unregisterServiceTask(existing);
    if (task.enabled) {
      await registerServiceTask(task);
    }

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: params.id,
      details: { operation: 'service_task_update', taskName: task.name },
    });

    res.json({ task });
  } catch (err) {
    next(err);
  }
});

// DELETE /:id/tasks/:taskId
coreRouter.delete('/:id/tasks/:taskId', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;

    const existing = await serviceTaskRepository.findUnique({ where: { id: params.taskId } });
    if (!existing || existing.serviceId !== params.id) {
      throw new AppError(404, 'Task not found', 'NOT_FOUND');
    }

    const { unregisterServiceTask } = await import('../../jobs/service-task-registry.js');
    await unregisterServiceTask(existing);
    await serviceTaskRepository.delete({ where: { id: existing.id } });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: params.id,
      details: { operation: 'service_task_delete', taskName: existing.name },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// POST /:id/tasks/:taskId/run — trigger an immediate run
coreRouter.post('/:id/tasks/:taskId/run', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;

    const existing = await serviceTaskRepository.findUnique({ where: { id: params.taskId } });
    if (!existing || existing.serviceId !== params.id) {
      throw new AppError(404, 'Task not found', 'NOT_FOUND');
    }

    await jobQueue.add('service-task', { taskId: existing.id, serviceId: existing.serviceId });

    res.status(202).json({ queued: true });
  } catch (err) {
    next(err);
  }
});

// --- Git app operations (catalog slug "app") ---

// POST /:id/app/redeploy — pull latest commit and redeploy
coreRouter.post('/:id/app/redeploy', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.catalogSlug !== 'app') throw new AppError(400, 'Not a git app', 'INVALID_SERVICE');

    const job = await jobRepository.create({
      data: {
        type: 'DEPLOY_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: { redeploy: true } as any,
      },
    });

    await jobQueue.add(
      'deploy-service',
      {
        jobId: job.id,
        serviceId: service.id,
        serverId: service.serverId,
        catalogSlug: 'app',
        config: service.config,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'SERVICE_DEPLOYED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'app_redeploy' },
    });

    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});

// POST /:id/app/rollback — roll back to the previous deployment
coreRouter.post('/:id/app/rollback', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.catalogSlug !== 'app') throw new AppError(400, 'Not a git app', 'INVALID_SERVICE');

    const job = await jobRepository.create({
      data: {
        type: 'DEPLOY_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: { rollback: true } as any,
      },
    });

    await jobQueue.add(
      'app-rollback',
      {
        jobId: job.id,
        serviceId: service.id,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'app_rollback' },
    });

    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});

// GET /:id/app/webhook — show (or lazily create) the auto-deploy webhook
coreRouter.get('/:id/app/webhook', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.catalogSlug !== 'app') throw new AppError(400, 'Not a git app', 'INVALID_SERVICE');

    const config = (service.config ?? {}) as Record<string, unknown>;
    let secret = config.webhook_secret as string | undefined;

    if (!secret) {
      const crypto = await import('crypto');
      secret = crypto.randomBytes(24).toString('hex');
      await serviceRepository.update({
        where: { id: service.id },
        data: { config: { ...config, webhook_secret: secret } as any },
      });
    }

    res.json({ path: `/api/webhooks/git/${service.id}?token=${secret}` });
  } catch (err) {
    next(err);
  }
});

// POST /:id/app/webhook/regenerate — rotate the webhook secret
coreRouter.post(
  '/:id/app/webhook/regenerate',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;
      const service = await serviceRepository.findUnique({ where: { id: serviceId } });
      if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
      if (service.catalogSlug !== 'app')
        throw new AppError(400, 'Not a git app', 'INVALID_SERVICE');

      const config = (service.config ?? {}) as Record<string, unknown>;
      const crypto = await import('crypto');
      const secret = crypto.randomBytes(24).toString('hex');
      await serviceRepository.update({
        where: { id: service.id },
        data: { config: { ...config, webhook_secret: secret } as any },
      });

      await auditRequest(req, {
        action: 'SERVICE_UPDATED',
        resource: 'service',
        resourceId: service.id,
        details: { operation: 'app_webhook_regenerate' },
      });

      res.json({ path: `/api/webhooks/git/${service.id}?token=${secret}` });
    } catch (err) {
      next(err);
    }
  }
);
