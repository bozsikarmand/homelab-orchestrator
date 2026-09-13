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
const deployServiceSchema = z.object({
  serverId: z.string(),
  catalogSlug: z.string().min(1),
  name: z.string().min(1).max(100),
  config: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .default({}),
});

export function registerLifecycleRoutes(coreRouter: Router): void {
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

      const { skip, take } = parsePagination(req.query as Record<string, unknown>);

      const where: Record<string, unknown> = { orgId };

      if (serverId) where.serverId = serverId;

      if (req.query.tag) {
        where.tags = { has: String(req.query.tag).toLowerCase() };
      }

      const [services, total] = await Promise.all([
        serviceRepository.findMany({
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

          skip,

          take,
        }),

        serviceRepository.count({ where }),
      ]);

      const result = services.map((s) => ({
        ...s,

        activeJobId: s.jobs[0]?.id ?? null,

        jobs: undefined,
      }));

      res.json({ services: result, total });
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

      const planCheck = await checkPlanLimit(orgId, 'services');

      if (!planCheck.allowed) {
        throw new AppError(
          403,

          `Service limit reached for current plan (${planCheck.current}/${planCheck.limit})`,

          'PLAN_LIMIT_EXCEEDED'
        );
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
        credentials = JSON.parse(await decryptAsync(service.credentials));
      } else {
        const secretsMgr = await getSecretsManager();

        if (!secretsMgr) {
          res.json({ credentials: null, backend: 'none', error: 'Secrets manager not configured' });

          return;
        }

        const secrets = await secretsMgr.readServiceSecrets(service.catalogSlug, serviceId);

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
        res.json({
          credentials: null,

          backend: isOpenBaoService ? 'local' : service.secretsBackend || 'none',
        });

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
        throw new AppError(
          400,
          'Service is running. Stop it before destroying.',
          'SERVICE_RUNNING'
        );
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

  // Update service cost
}
