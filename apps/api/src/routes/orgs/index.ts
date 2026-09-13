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

import { registerCoreRoutes } from './core.js';
import { registerMembersRoutes } from './members.js';
import { registerIdentityRoutes } from './identity.js';
import { registerAcmeRoutes } from './acme.js';
import { registerBudgetRoutes } from './budget.js';

export const orgsRouter: Router = Router();

registerCoreRoutes(orgsRouter);
registerMembersRoutes(orgsRouter);
registerIdentityRoutes(orgsRouter);
registerAcmeRoutes(orgsRouter);
registerBudgetRoutes(orgsRouter);
