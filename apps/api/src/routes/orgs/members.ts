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

export function registerMembersRoutes(orgsRouter: Router): void {
  orgsRouter.get('/:orgId/members', authenticate, requireOrg('VIEWER'), async (req, res) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const { skip, take } = parsePagination(req.query as Record<string, unknown>);

      const [members, total] = await Promise.all([
        orgMemberRepository.findMany({
          where: { orgId },

          include: {
            user: { select: { id: true, email: true, name: true, createdAt: true } },
          },

          orderBy: { createdAt: 'asc' },

          skip,

          take,
        }),

        orgMemberRepository.count({ where: { orgId } }),
      ]);

      res.json({ members, total });
    } catch (error) {
      logger.error('Failed to list members:', error);

      res.status(500).json({ error: 'Failed to list members' });
    }
  });

  // Add member to org

  orgsRouter.post('/:orgId/members', authenticate, requireOrg('ADMIN'), async (req, res) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const addMemberSchema = z.object({
        email: z.string().email(),

        role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']),
      });

      const { email, role } = addMemberSchema.parse(req.body);

      const user = await userRepository.findUnique({ where: { email } });

      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }

      const existing = await orgMemberRepository.findUnique({
        where: { orgId_userId: { orgId, userId: user.id } },
      });

      if (existing) {
        return res.status(400).json({ error: 'User is already a member' });
      }

      const member = await orgMemberRepository.create({
        data: { orgId, userId: user.id, role },

        include: {
          user: { select: { id: true, email: true, name: true } },
        },
      });

      await auditRequest(req, {
        action: 'ORG_MEMBER_ADDED',

        resource: 'org_member',

        resourceId: member.id,

        details: { email, role },
      });

      res.status(201).json(member);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: 'Validation failed', details: error.issues });
      }

      logger.error('Failed to add member:', error);

      res.status(500).json({ error: 'Failed to add member' });
    }
  });

  // Remove member from org

  orgsRouter.delete(
    '/:orgId/members/:memberId',

    authenticate,

    requireOrg('ADMIN'),

    async (req, res) => {
      try {
        const { memberId } = req.params as Record<string, string>;

        const member = await orgMemberRepository.findUnique({
          where: { id: memberId },

          include: { user: { select: { email: true } } },
        });

        if (!member) {
          return res.status(404).json({ error: 'Member not found' });
        }

        if (member.role === 'OWNER') {
          return res.status(400).json({ error: 'Cannot remove the owner' });
        }

        await orgMemberRepository.delete({ where: { id: memberId } });

        await auditRequest(req, {
          action: 'ORG_MEMBER_REMOVED',

          resource: 'org_member',

          resourceId: memberId,

          details: { email: member.user.email },
        });

        res.json({ message: 'Member removed' });
      } catch (error) {
        logger.error('Failed to remove member:', error);

        res.status(500).json({ error: 'Failed to remove member' });
      }
    }
  );

  // ---------------------------------------------------------------------------

  // Org settings (domain, network, etc.)

  // ---------------------------------------------------------------------------

  // Get org settings

  orgsRouter.get('/:orgId/teams', authenticate, requireOrg('VIEWER'), async (req, res, next) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const teams = await teamRepository.findMany({
        where: { orgId },

        include: {
          members: { include: { user: { select: { id: true, email: true, name: true } } } },

          quota: true,
        },

        orderBy: { createdAt: 'asc' },
      });

      res.json({ teams });
    } catch (err) {
      next(err);
    }
  });

  // Team quotas

  orgsRouter.get(
    '/:orgId/teams/:teamId/quota',

    authenticate,

    requireOrg('ADMIN'),

    async (req, res, next) => {
      try {
        const teamId = (req.params as Record<string, string>).teamId;

        const quota = await teamQuotaRepository.findUnique({ where: { teamId } });

        res.json({ quota });
      } catch (err) {
        next(err);
      }
    }
  );

  orgsRouter.put(
    '/:orgId/teams/:teamId/quota',

    authenticate,

    requireOrg('ADMIN'),

    async (req, res, next) => {
      try {
        const teamId = (req.params as Record<string, string>).teamId;

        const body = z

          .object({
            maxCpuCores: z.number().int().min(1).optional().nullable(),

            maxMemoryMB: z.number().int().min(1).optional().nullable(),

            maxDiskGB: z.number().int().min(1).optional().nullable(),

            maxServices: z.number().int().min(1).optional().nullable(),
          })

          .parse(req.body);

        const quota = await teamQuotaRepository.upsert({
          where: { teamId },

          create: { teamId, ...body },

          update: body,
        });

        res.json({ quota });
      } catch (err) {
        next(err);
      }
    }
  );

  // LDAP directory sync configuration
}
