import { configDriftReportRepository } from '../../../repositories/configDriftReport.js';
import { gitBuildStatusRepository } from '../../../repositories/gitBuildStatus.js';
import { healthCheckResultRepository } from '../../../repositories/healthCheckResult.js';
import { jobRepository } from '../../../repositories/job.js';
import { orgMemberRepository } from '../../../repositories/orgMember.js';
import { serverRepository } from '../../../repositories/server.js';
import { serviceRepository } from '../../../repositories/service.js';
import { serviceCredentialVersionRepository } from '../../../repositories/serviceCredentialVersion.js';
import { serviceMeshPolicyRepository } from '../../../repositories/serviceMeshPolicy.js';
import { serviceSloRepository } from '../../../repositories/serviceSlo.js';
import { serviceVersionRepository } from '../../../repositories/serviceVersion.js';
import { tfStateSnapshotRepository } from '../../../repositories/tfStateSnapshot.js';
import { vulnerabilityReportRepository } from '../../../repositories/vulnerabilityReport.js';
import { Router } from 'express';
import { z } from 'zod';
import { jobQueue } from '../../../lib/queue.js';
import { parsePagination } from '../../../lib/pagination.js';
import { requireOrg, requireServiceAccess } from '../../../middleware/rbac.js';
import { AppError } from '../../../middleware/error.js';
import { auditRequest } from '../../../services/audit.js';
import { decryptAsync } from '../../../services/config.js';
import { getSecretsManager } from '../../../services/secrets-manager.js';
import { createProvider } from '../../../providers/registry.js';
import { checkPlanLimit } from '../../../services/license.js';
import multer from 'multer';
import { readFileSync, unlinkSync } from 'fs';
import { Client as SSHClient } from 'ssh2';
import { topoSort } from './toposort.js';

export function registerOverviewRoutes(coreRouter: Router): void {
  coreRouter.get('/org/:orgId/graph', requireOrg('VIEWER'), async (req, res, next) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      // Cap graph result size to protect memory and response time; the frontend

      // can paginate or request follow-up pages if needed.

      const { limit, take } = parsePagination(req.query as { limit?: string; offset?: string }, {
        defaultLimit: 500,

        maxLimit: 1000,
      });

      const services = await serviceRepository.findMany({
        where: { orgId },

        select: { id: true, name: true, catalogSlug: true, status: true, dependsOn: true },

        orderBy: { createdAt: 'desc' },

        take,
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

  coreRouter.patch(
    '/:id/builds/:buildId',
    requireServiceAccess('ADMIN'),
    async (req, res, next) => {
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
    }
  );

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

        // Bounded sample: availability/p95 over 30 days of dense polling is

        // well-approximated by 10k rows; previously the full set loaded into

        // memory per request.

        take: 10_000,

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
}
