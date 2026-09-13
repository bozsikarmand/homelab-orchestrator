import { jobRepository } from '../../repositories/job.js';
import { ldapDirectoryConfigRepository } from '../../repositories/ldapDirectoryConfig.js';
import { orgMemberRepository } from '../../repositories/orgMember.js';
import {
  organizationRepository,
  createOrganizationWithOwner,
  deleteOrganizationWithDependencies,
} from '../../repositories/organization.js';
import { serverRepository } from '../../repositories/server.js';
import { serviceRepository } from '../../repositories/service.js';
import { teamRepository } from '../../repositories/team.js';
import { teamQuotaRepository } from '../../repositories/teamQuota.js';
import { userRepository } from '../../repositories/user.js';
import { logger } from '../../lib/logger.js';
import { Router } from 'express';
import { z } from 'zod';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs/promises';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { prisma } from '../../lib/prisma.js';
import { authenticate } from '../../middleware/auth.js';
import { requireOrg } from '../../middleware/rbac.js';
import { requireFeature } from '../../middleware/feature.js';
import { AppError } from '../../middleware/error.js';
import { auditRequest } from '../../services/audit.js';
import { getConfigService, encryptAsync, decryptAsync } from '../../services/config.js';
import { parsePagination } from '../../lib/pagination.js';
import { getSecretsManager } from '../../services/secrets-manager.js';
import { jobQueue } from '../../lib/queue.js';
import YAML from 'yaml';

const execFileAsync = promisify(execFile);

export function registerCoreRoutes(orgsRouter: Router): void {
  orgsRouter.get('/', authenticate, async (req, res) => {
    try {
      const { limit, offset, take, skip } = parsePagination(req.query as Record<string, string>);

      const [memberships, total] = await Promise.all([
        orgMemberRepository.findMany({
          where: { userId: req.user!.userId },

          select: { role: true, orgId: true },

          orderBy: { createdAt: 'desc' },

          take,

          skip,
        }),

        orgMemberRepository.count({ where: { userId: req.user!.userId } }),
      ]);

      const orgIds = memberships.map((m) => m.orgId);

      const roleByOrgId = new Map(memberships.map((m) => [m.orgId, m.role]));

      const orgs =
        orgIds.length > 0
          ? await organizationRepository.findMany({
              where: { id: { in: orgIds } },

              select: {
                id: true,

                name: true,

                slug: true,

                plan: true,

                createdAt: true,

                updatedAt: true,

                _count: { select: { members: true, servers: true, services: true } },
              },
            })
          : [];

      res.json({
        orgs: orgs.map((org) => ({ ...org, role: roleByOrgId.get(org.id) })),

        pagination: { limit, offset, total },
      });
    } catch (error) {
      logger.error('Failed to list orgs:', error);

      res.status(500).json({ error: 'Failed to list organizations' });
    }
  });

  // Cost report for org

  orgsRouter.get('/:orgId/costs', authenticate, requireOrg('VIEWER'), async (req, res) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const servers = await serverRepository.findMany({
        where: { orgId },

        select: { id: true, name: true, costCurrency: true, costPerHour: true, status: true },
      });

      const services = await serviceRepository.findMany({
        where: { orgId },

        select: {
          id: true,

          name: true,

          catalogSlug: true,

          costCurrency: true,

          monthlyCost: true,

          status: true,
        },
      });

      const hoursInMonth = 730;

      const serverTotal = servers.reduce((sum, s) => sum + Number(s.costPerHour) * hoursInMonth, 0);

      const serviceTotal = services.reduce((sum, s) => sum + Number(s.monthlyCost), 0);

      res.json({
        currency: servers[0]?.costCurrency || services[0]?.costCurrency || 'EUR',

        servers: servers.map((s) => ({ ...s, monthlyCost: Number(s.costPerHour) * hoursInMonth })),

        services,

        total: serverTotal + serviceTotal,
      });
    } catch (error) {
      logger.error('Failed to get cost report:', error);

      res.status(500).json({ error: 'Failed to get cost report' });
    }
  });

  // Get org details

  orgsRouter.get('/:orgId', authenticate, requireOrg('VIEWER'), async (req, res) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const org = await organizationRepository.findUnique({
        where: { id: orgId },

        include: {
          _count: { select: { members: true, servers: true, services: true, jobs: true } },
        },
      });

      if (!org) {
        return res.status(404).json({ error: 'Organization not found' });
      }

      res.json({ ...org, currentRole: req.orgMember!.role });
    } catch (error) {
      logger.error('Failed to get org:', error);

      res.status(500).json({ error: 'Failed to get organization' });
    }
  });

  const createOrgSchema = z.object({
    name: z.string().min(1).max(100),

    slug: z

      .string()

      .min(2)

      .max(50)

      .regex(/^[a-z0-9-]+$/),
  });

  // Create organization

  orgsRouter.post('/', authenticate, async (req, res) => {
    try {
      const data = createOrgSchema.parse(req.body);

      const existing = await organizationRepository.findUnique({
        where: { slug: data.slug },
      });

      if (existing) {
        return res.status(400).json({ error: 'Slug already taken' });
      }

      const org = await createOrganizationWithOwner(data, req.user!.userId);

      await auditRequest(req, {
        action: 'ORG_CREATED',

        resource: 'organization',

        resourceId: org.id,

        details: { name: org.name, slug: org.slug },
      });

      res.status(201).json(org);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: 'Validation failed', details: error.issues });
      }

      logger.error('Failed to create org:', error);

      res.status(500).json({ error: 'Failed to create organization' });
    }
  });

  // Update organization

  orgsRouter.patch('/:orgId', authenticate, requireOrg('ADMIN'), async (req, res) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const updateSchema = z.object({
        name: z.string().min(1).max(100).optional(),
      });

      const data = updateSchema.parse(req.body);

      const org = await organizationRepository.update({
        where: { id: orgId },

        data,
      });

      await auditRequest(req, {
        action: 'ORG_UPDATED',

        resource: 'organization',

        resourceId: org.id,

        details: data,
      });

      res.json(org);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: 'Validation failed', details: error.issues });
      }

      logger.error('Failed to update org:', error);

      res.status(500).json({ error: 'Failed to update organization' });
    }
  });

  // List org members

  orgsRouter.get('/:orgId/settings', authenticate, requireOrg('VIEWER'), async (req, res) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const configService = getConfigService();

      const settings = await configService.getOrgSettings(orgId);

      res.json(settings);
    } catch (error) {
      logger.error('Failed to get org settings:', error);

      res.status(500).json({ error: 'Failed to get org settings' });
    }
  });

  // F-P2-018: strict schema rejects unknown keys instead of silently passing

  // them through to deploy logic.

  const orgSettingsSchema = z

    .object({
      domain: z.string().max(253).optional(),

      defaultGateway: z.string().max(45).optional(),

      subnetMask: z.string().max(5).optional(),

      gitopsRepo: z.string().url().optional(),

      gitopsBranch: z.string().max(100).optional(),

      gitopsToken: z.string().max(500).optional(),

      auditLogRetentionDays: z.coerce.number().int().min(1).max(365).optional(),
    })

    .strict();

  // Trigger GitOps sync from configured repo

  orgsRouter.post('/:orgId/gitops-sync', authenticate, requireOrg('ADMIN'), async (req, res) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const configService = getConfigService();

      const settings = await configService.getOrgSettings(orgId);

      const repoUrl = req.body.repoUrl || settings.gitopsRepo;

      const branch = req.body.branch || settings.gitopsBranch || 'main';

      const token = req.body.token || settings.gitopsToken;

      if (!repoUrl) return res.status(400).json({ error: 'GitOps repository not configured' });

      // F-P2-012: validate the repository URL and avoid embedding the token in the

      // clone URL. Use an HTTPS Authorization header instead.

      let parsedUrl: URL;

      try {
        parsedUrl = new URL(repoUrl);
      } catch {
        return res.status(400).json({ error: 'Invalid GitOps repository URL' });
      }

      if (parsedUrl.protocol !== 'https:') {
        return res.status(400).json({ error: 'GitOps repository must use HTTPS' });
      }

      const cloneDir = path.join(os.tmpdir(), `gitops-${orgId}-${Date.now()}`);

      const gitArgs = ['clone', '--depth', '1', '--branch', branch];

      gitArgs.push('-c', 'http.followRedirects=false');

      if (token) {
        gitArgs.push('-c', `http.extraHeader=Authorization: token ${token}`);
      }

      gitArgs.push(repoUrl, cloneDir);

      await execFileAsync('git', gitArgs, {
        timeout: 120000,

        env: {
          ...process.env,

          GIT_TERMINAL_PROMPT: '0',
        },
      });

      // Look for service definitions in homelab/services/*.yaml or services/*.yaml

      const possibleDirs = [
        path.join(cloneDir, 'homelab', 'services'),

        path.join(cloneDir, 'services'),

        path.join(cloneDir, 'homelab'),

        cloneDir,
      ];

      let definitions: any[] = [];

      for (const dir of possibleDirs) {
        try {
          const entries = await fs.readdir(dir);

          const files = entries.filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'));

          for (const file of files) {
            const content = await fs.readFile(path.join(dir, file), 'utf-8');

            const parsed = YAML.parse(content);

            if (
              parsed &&
              (Array.isArray(parsed) ? parsed.length > 0 : Object.keys(parsed).length > 0)
            ) {
              definitions = definitions.concat(Array.isArray(parsed) ? parsed : [parsed]);
            }
          }
        } catch {
          // directory may not exist
        }
      }

      await fs.rm(cloneDir, { recursive: true, force: true });

      if (definitions.length === 0) {
        return res.status(400).json({ error: 'No service definitions found in repository' });
      }

      const results: { name: string; action: string; serviceId?: string }[] = [];

      for (const def of definitions) {
        if (!def.name || !def.catalogSlug || !def.serverId) continue;

        const existing = await serviceRepository.findFirst({
          where: { orgId, name: def.name },

          select: { id: true, status: true },
        });

        if (existing) {
          await serviceRepository.update({
            where: { id: existing.id },

            data: {
              catalogSlug: def.catalogSlug,

              config: def.config || {},

              dependsOn: def.dependsOn || [],
            },
          });

          results.push({ name: def.name, action: 'updated', serviceId: existing.id });
        } else {
          const created = await serviceRepository.create({
            data: {
              orgId,

              serverId: def.serverId,

              catalogSlug: def.catalogSlug,

              name: def.name,

              config: def.config || {},

              dependsOn: def.dependsOn || [],

              status: 'PENDING',
            },
          });

          results.push({ name: def.name, action: 'created', serviceId: created.id });

          await jobQueue.add('deploy-service', {
            jobId: `gitops-${created.id}-${Date.now()}`,

            serviceId: created.id,

            orgId,
          });
        }
      }

      await auditRequest(req, {
        action: 'ORG_SETTINGS_UPDATED',

        resource: 'organization',

        resourceId: orgId,

        details: { gitopsSync: true, results },
      });

      res.json({ synced: results.length, results });
    } catch (error) {
      logger.error('GitOps sync failed:', error);

      res.status(500).json({
        error: 'GitOps sync failed',

        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // Toggle org-level MFA requirement

  orgsRouter.put('/:orgId/settings', authenticate, requireOrg('ADMIN'), async (req, res) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const data = orgSettingsSchema.parse(req.body);

      const configService = getConfigService();

      await configService.setOrgSettings(orgId, data);

      await auditRequest(req, {
        action: 'ORG_SETTINGS_UPDATED',

        resource: 'organization',

        resourceId: orgId,

        details: data,
      });

      const settings = await configService.getOrgSettings(orgId);

      res.json(settings);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: 'Validation failed', details: error.issues });
      }

      logger.error('Failed to update org settings:', error);

      res.status(500).json({ error: 'Failed to update org settings' });
    }
  });

  // Permanently delete an organization and all of its data (GDPR right to erasure).

  orgsRouter.delete('/:orgId', authenticate, requireOrg('OWNER'), async (req, res, next) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const services = await serviceRepository.findMany({
        where: { orgId },

        select: { id: true, catalogSlug: true },
      });

      const secretsMgr = await getSecretsManager();

      if (secretsMgr) {
        for (const service of services) {
          try {
            await secretsMgr.deleteServiceSecrets(service.catalogSlug, service.id);
          } catch (secretError) {
            logger.error(
              `Failed to delete ${secretsMgr.backend} secrets for service ${service.id}:`,

              secretError instanceof Error ? secretError.message : String(secretError)
            );
          }
        }
      }

      await deleteOrganizationWithDependencies(orgId);

      await auditRequest(req, {
        action: 'ORG_DELETED',

        resource: 'organization',

        resourceId: orgId,

        details: { serviceCount: services.length, secretsCleared: !!secretsMgr },
      });

      res.json({ message: 'Organization deleted', orgId });
    } catch (err) {
      next(err);
    }
  });

  // ---------------------------------------------------------------------------

  // Organisation-wide data export (GDPR Article 20 data portability)

  // ---------------------------------------------------------------------------

  orgsRouter.post(
    '/:orgId/export',

    authenticate,

    requireOrg('ADMIN'),

    requireFeature('audit_export'),

    async (req, res, next) => {
      try {
        const orgId = (req.params as Record<string, string>).orgId;

        const job = await jobRepository.create({
          data: {
            orgId,

            type: 'ORG_DATA_EXPORT',

            status: 'PENDING',

            triggeredById: req.user!.userId,

            payload: { requestedBy: req.user!.userId },
          },
        });

        await jobQueue.add('org-data-export', {
          orgId,

          jobId: job.id,

          correlationId: req.headers['x-correlation-id'] as string | undefined,
        });

        await auditRequest(req, {
          action: 'ORG_EXPORT_REQUESTED',

          resource: 'organization',

          resourceId: orgId,

          details: { jobId: job.id },
        });

        res.status(202).json({ jobId: job.id, status: 'PENDING' });
      } catch (err) {
        next(err);
      }
    }
  );

  orgsRouter.get(
    '/:orgId/export/:jobId',

    authenticate,

    requireOrg('ADMIN'),

    async (req, res, next) => {
      try {
        const { orgId, jobId } = req.params as Record<string, string>;

        const job = await jobRepository.findUnique({
          where: { id: jobId },
        });

        if (!job || job.orgId !== orgId || job.type !== 'ORG_DATA_EXPORT') {
          return next(new AppError(404, 'Export job not found', 'NOT_FOUND'));
        }

        res.json({
          jobId: job.id,

          status: job.status,

          progress: job.progress,

          result: job.result,

          error: job.error,

          createdAt: job.createdAt,

          completedAt: job.completedAt,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  orgsRouter.get(
    '/:orgId/export/:jobId/download',

    authenticate,

    requireOrg('ADMIN'),

    async (req, res, next) => {
      try {
        const { orgId, jobId } = req.params as Record<string, string>;

        const job = await jobRepository.findUnique({
          where: { id: jobId },
        });

        if (!job || job.orgId !== orgId || job.type !== 'ORG_DATA_EXPORT') {
          return next(new AppError(404, 'Export job not found', 'NOT_FOUND'));
        }

        if (job.status !== 'COMPLETED') {
          return next(new AppError(400, 'Export not ready', 'EXPORT_NOT_READY'));
        }

        const result = job.result as { archivePath?: string } | null;

        if (!result?.archivePath) {
          return next(new AppError(404, 'Export archive missing', 'ARCHIVE_MISSING'));
        }

        const filename = `${orgId}-${jobId}.json.enc`;

        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

        res.setHeader('Content-Type', 'application/octet-stream');

        res.sendFile(path.resolve(result.archivePath));
      } catch (err) {
        next(err);
      }
    }
  );
}
