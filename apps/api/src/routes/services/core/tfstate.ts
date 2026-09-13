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

export function registerTfstateRoutes(coreRouter: Router): void {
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
}
