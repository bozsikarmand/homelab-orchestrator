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

export function registerIdentityRoutes(orgsRouter: Router): void {
  orgsRouter.patch(
    '/:orgId/require-mfa',

    authenticate,

    requireOrg('ADMIN'),

    async (req, res, next) => {
      try {
        const orgId = (req.params as Record<string, string>).orgId;

        const { requireMfa } = z.object({ requireMfa: z.boolean() }).parse(req.body);

        const org = await organizationRepository.update({
          where: { id: orgId },

          data: { requireMfa },

          select: { id: true, name: true, requireMfa: true },
        });

        await auditRequest(req, {
          action: 'ORG_SETTINGS_UPDATED',

          resource: 'organization',

          resourceId: org.id,

          details: { requireMfa },
        });

        res.json(org);
      } catch (err) {
        next(err);
      }
    }
  );

  // Team management

  orgsRouter.get('/:orgId/ldap', authenticate, requireOrg('ADMIN'), async (req, res, next) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const config = await ldapDirectoryConfigRepository.findUnique({ where: { orgId } });

      res.json({ config: config ? { ...config, bindPassword: undefined } : null });
    } catch (err) {
      next(err);
    }
  });

  orgsRouter.put('/:orgId/ldap', authenticate, requireOrg('ADMIN'), async (req, res, next) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const body = z

        .object({
          url: z.string().url(),

          bindDn: z.string().min(1),

          bindPassword: z.string().min(1),

          baseDn: z.string().min(1),

          groupFilter: z.string().optional(),

          enabled: z.boolean().default(true),
        })

        .parse(req.body);

      const encryptedBody = {
        ...body,

        bindPassword: await encryptAsync(body.bindPassword),
      };

      const config = await ldapDirectoryConfigRepository.upsert({
        where: { orgId },

        create: { orgId, ...encryptedBody },

        update: encryptedBody,
      });

      res.json({ config: { ...config, bindPassword: undefined } });
    } catch (err) {
      next(err);
    }
  });

  orgsRouter.post(
    '/:orgId/ldap/sync',
    authenticate,
    requireOrg('ADMIN'),
    async (req, res, next) => {
      try {
        const orgId = (req.params as Record<string, string>).orgId;

        const config = await ldapDirectoryConfigRepository.findUnique({ where: { orgId } });

        if (!config) return res.status(404).json({ error: 'LDAP not configured' });

        const job = await jobRepository.create({
          data: { orgId, type: 'LDAP_SYNC', triggeredById: req.user!.userId },
        });

        await jobQueue.add('ldap-sync', { jobId: job.id, orgId }, { attempts: 1 });

        res.json({ jobId: job.id });
      } catch (err) {
        next(err);
      }
    }
  );

  // Update SAML / SSO settings

  orgsRouter.patch(
    '/:orgId/saml',

    authenticate,

    requireOrg('ADMIN'),

    requireFeature('saml'),

    async (req, res, next) => {
      try {
        const orgId = (req.params as Record<string, string>).orgId;

        const body = z

          .object({
            samlEnabled: z.boolean().optional(),

            samlEntityId: z.string().optional().nullable(),

            samlMetadataUrl: z.string().url().optional().nullable(),

            enforceSso: z.boolean().optional(),
          })

          .parse(req.body);

        const org = await organizationRepository.update({
          where: { id: orgId },

          data: {
            samlEnabled: body.samlEnabled,

            samlEntityId: body.samlEntityId === null ? null : body.samlEntityId,

            samlMetadataUrl: body.samlMetadataUrl === null ? null : body.samlMetadataUrl,

            enforceSso: body.enforceSso,
          },

          select: {
            id: true,

            samlEnabled: true,

            samlEntityId: true,

            samlMetadataUrl: true,

            enforceSso: true,
          },
        });

        await auditRequest(req, {
          action: 'ORG_SETTINGS_UPDATED',

          resource: 'organization',

          resourceId: org.id,

          details: { saml: body },
        });

        res.json(org);
      } catch (err) {
        next(err);
      }
    }
  );

  // Update notification quiet hours

  orgsRouter.patch(
    '/:orgId/quiet-hours',

    authenticate,

    requireOrg('ADMIN'),

    async (req, res, next) => {
      try {
        const orgId = (req.params as Record<string, string>).orgId;

        const body = z

          .object({
            quietHoursEnabled: z.boolean().optional(),

            quietHoursStart: z.number().int().min(0).max(1439).optional().nullable(),

            quietHoursEnd: z.number().int().min(0).max(1439).optional().nullable(),
          })

          .parse(req.body);

        const org = await organizationRepository.update({
          where: { id: orgId },

          data: {
            quietHoursEnabled: body.quietHoursEnabled,

            quietHoursStart: body.quietHoursStart === null ? null : body.quietHoursStart,

            quietHoursEnd: body.quietHoursEnd === null ? null : body.quietHoursEnd,
          },

          select: { id: true, quietHoursEnabled: true, quietHoursStart: true, quietHoursEnd: true },
        });

        await auditRequest(req, {
          action: 'ORG_SETTINGS_UPDATED',

          resource: 'organization',

          resourceId: org.id,

          details: { quietHours: body },
        });

        res.json(org);
      } catch (err) {
        next(err);
      }
    }
  );

  // Update ACME / Let's Encrypt settings
}
