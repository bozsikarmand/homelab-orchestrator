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

export function registerBudgetRoutes(orgsRouter: Router): void {
  orgsRouter.patch('/:orgId/budget', authenticate, requireOrg('ADMIN'), async (req, res, next) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const { monthlyBudget, budgetCurrency } = z

        .object({
          monthlyBudget: z.number().min(0).optional(),

          budgetCurrency: z.string().min(1).max(3).optional(),
        })

        .parse(req.body);

      const org = await organizationRepository.update({
        where: { id: orgId },

        data: {
          monthlyBudget: monthlyBudget !== undefined ? monthlyBudget : undefined,

          budgetCurrency,
        },

        select: { id: true, monthlyBudget: true, budgetCurrency: true },
      });

      await auditRequest(req, {
        action: 'ORG_SETTINGS_UPDATED',

        resource: 'organization',

        resourceId: org.id,

        details: { monthlyBudget, budgetCurrency },
      });

      res.json(org);
    } catch (err) {
      next(err);
    }
  });

  // Cost allocation by service tags

  orgsRouter.get(
    '/:orgId/costs-by-tag',

    authenticate,

    requireOrg('VIEWER'),

    async (req, res, next) => {
      try {
        const orgId = (req.params as Record<string, string>).orgId;

        const services = await serviceRepository.findMany({
          where: { orgId, status: 'RUNNING' },

          select: { tags: true, monthlyCost: true, costCurrency: true },
        });

        const totals: Record<string, { amount: number; currency: string; services: number }> = {};

        for (const service of services) {
          const tags = service.tags.length > 0 ? service.tags : ['untagged'];

          for (const tag of tags) {
            if (!totals[tag])
              totals[tag] = { amount: 0, currency: service.costCurrency || 'EUR', services: 0 };

            totals[tag].amount += Number(service.monthlyCost || 0);

            totals[tag].services++;
          }
        }

        const result = Object.entries(totals)

          .map(([tag, data]) => ({ tag, ...data, amount: Math.round(data.amount * 100) / 100 }))

          .sort((a, b) => b.amount - a.amount);

        res.json({ tags: result, total: result.reduce((sum, t) => sum + t.amount, 0) });
      } catch (err) {
        next(err);
      }
    }
  );

  // Cost anomaly detection (current vs previous period)

  orgsRouter.get(
    '/:orgId/cost-anomalies',

    authenticate,

    requireOrg('VIEWER'),

    async (req, res, next) => {
      try {
        const orgId = (req.params as Record<string, string>).orgId;

        const days = Math.min(Number(req.query.days) || 30, 365);

        const threshold = Math.min(Number(req.query.threshold) || 20, 100);

        const now = new Date();

        const currentStart = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

        const previousStart = new Date(currentStart.getTime() - days * 24 * 60 * 60 * 1000);

        const servers = await serverRepository.findMany({
          where: { orgId },

          select: { id: true, costPerHour: true, status: true, createdAt: true },
        });

        const hoursInPeriod = days * 24;

        const currentSpend = servers

          .filter((s) => s.status === 'CONNECTED')

          .reduce((sum, s) => sum + Number(s.costPerHour || 0) * hoursInPeriod, 0);

        const previousSpend = servers

          .filter((s) => s.createdAt < currentStart)

          .reduce((sum, s) => sum + Number(s.costPerHour || 0) * hoursInPeriod, 0);

        const increasePct =
          previousSpend > 0 ? ((currentSpend - previousSpend) / previousSpend) * 100 : 0;

        const anomalous = increasePct > threshold;

        res.json({
          days,

          threshold,

          currentSpend,

          previousSpend,

          increasePct: Math.round(increasePct * 10) / 10,

          anomalous,

          serverCount: servers.filter((s) => s.status === 'CONNECTED').length,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Get current spend vs budget

  orgsRouter.get('/:orgId/budget', authenticate, requireOrg('VIEWER'), async (req, res, next) => {
    try {
      const orgId = (req.params as Record<string, string>).orgId;

      const org = await organizationRepository.findUnique({
        where: { id: orgId },

        select: { monthlyBudget: true, budgetCurrency: true },
      });

      if (!org) throw new AppError(404, 'Organization not found', 'NOT_FOUND');

      const hoursInMonth = 730;

      const servers = await serverRepository.findMany({
        where: { orgId },

        select: { costPerHour: true, costCurrency: true, status: true },
      });

      const services = await serviceRepository.findMany({
        where: { orgId },

        select: { monthlyCost: true, costCurrency: true },
      });

      const currency = org.budgetCurrency || 'EUR';

      const serverSpend = servers

        .filter((s) => s.status === 'CONNECTED' && s.costCurrency === currency)

        .reduce((sum, s) => sum + Number(s.costPerHour || 0) * hoursInMonth, 0);

      const serviceSpend = services

        .filter((s) => s.costCurrency === currency)

        .reduce((sum, s) => sum + Number(s.monthlyCost || 0), 0);

      const currentSpend = serverSpend + serviceSpend;

      res.json({
        budget: org.monthlyBudget,

        currency,

        currentSpend,

        projectedSpend: currentSpend,

        overBudget: org.monthlyBudget ? currentSpend > Number(org.monthlyBudget) : false,
      });
    } catch (err) {
      next(err);
    }
  });

  // Update org settings
}
