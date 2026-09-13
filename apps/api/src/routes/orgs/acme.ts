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

export function registerAcmeRoutes(orgsRouter: Router): void {
  orgsRouter.patch('/:orgId/acme', authenticate, requireOrg('ADMIN'), async (req, res, next) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const { acmeEmail, acmeEnabled } = z

        .object({
          acmeEmail: z.string().email().optional(),

          acmeEnabled: z.boolean().optional(),
        })

        .parse(req.body);

      const org = await organizationRepository.update({
        where: { id: orgId },

        data: { acmeEmail, acmeEnabled },

        select: { id: true, name: true, acmeEmail: true, acmeEnabled: true },
      });

      await auditRequest(req, {
        action: 'ORG_SETTINGS_UPDATED',

        resource: 'organization',

        resourceId: org.id,

        details: { acmeEmail, acmeEnabled },
      });

      res.json(org);
    } catch (err) {
      next(err);
    }
  });

  // Trigger ACME certificate renewal for all org domains

  orgsRouter.post(
    '/:orgId/acme/renew',
    authenticate,
    requireOrg('ADMIN'),
    async (req, res, next) => {
      try {
        const orgId = (req.params as Record<string, string>).orgId;

        const org = await organizationRepository.findUnique({ where: { id: orgId } });

        if (!org) throw new AppError(404, 'Organization not found', 'NOT_FOUND');

        if (!org.acmeEnabled || !org.acmeEmail)
          throw new AppError(400, 'ACME not configured', 'NOT_CONFIGURED');

        const domains = await serviceRepository.findMany({
          where: { orgId, domain: { not: null } },

          select: { id: true, domain: true },
        });

        const job = await jobRepository.create({
          data: {
            orgId,

            type: 'ACME_RENEWAL',

            triggeredById: req.user!.userId,
          },
        });

        await jobQueue.add(
          'acme-renewal',

          {
            jobId: job.id,

            orgId,

            email: org.acmeEmail,

            domains: domains.map((d) => d.domain).filter(Boolean),
          },

          { attempts: 1 }
        );

        await auditRequest(req, {
          action: 'ORG_SETTINGS_UPDATED',

          resource: 'organization',

          resourceId: org.id,

          details: { acmeRenewal: true },
        });

        res.json({ success: true, jobId: job.id });
      } catch (err) {
        next(err);
      }
    }
  );

  // Update org budget
}
