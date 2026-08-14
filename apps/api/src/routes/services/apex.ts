import { backupRepository } from '../../repositories/backup.js';
import { healthCheckResultRepository } from '../../repositories/healthCheckResult.js';
import { jobRepository } from '../../repositories/job.js';
import { serviceRepository } from '../../repositories/service.js';
import { serviceLogRepository } from '../../repositories/serviceLog.js';
import { Router } from 'express';
import { z } from 'zod';
import { jobQueue } from '../../lib/queue.js';
import { requireServiceAccess } from '../../middleware/rbac.js';
import { AppError } from '../../middleware/error.js';
import { auditRequest } from '../../services/audit.js';
import { gitStatus } from '../../services/apex/git.js';
import { getInstalledVersions, listWorkspaces } from '../../services/apex/lifecycle.js';

export const apexRouter: Router = Router();

const gitExportSchema = z.object({
  workspace: z.string().optional(),
  appIds: z.array(z.number().int().positive()).min(1),
  branch: z.string().optional(),
  message: z.string().optional(),
});

const gitImportSchema = z.object({
  workspace: z.string().optional(),
  appIds: z.array(z.number().int().positive()).optional(),
  branch: z.string().optional(),
  message: z.string().optional(),
});

function isApexService(service: { catalogSlug: string }): boolean {
  return service.catalogSlug === 'apex';
}

// GET /:id/apex/git/status
apexRouter.get('/:id/apex/git/status', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const status = await gitStatus(serviceId);
    res.json({ status });
  } catch (err) {
    next(err);
  }
});

// POST /:id/apex/git/export
apexRouter.post('/:id/apex/git/export', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const data = gitExportSchema.parse(req.body);

    const job = await jobRepository.create({
      data: {
        type: 'APEX_GIT_SYNC',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: { direction: 'export', ...data } as any,
      },
    });

    await jobQueue.add(
      'apex-git-sync',
      {
        jobId: job.id,
        serviceId: service.id,
        direction: 'export',
        ...data,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'apex_git_export', appIds: data.appIds },
    });

    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});

// POST /:id/apex/git/import
apexRouter.post('/:id/apex/git/import', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const data = gitImportSchema.parse(req.body);

    const job = await jobRepository.create({
      data: {
        type: 'APEX_GIT_SYNC',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: { direction: 'import', ...data } as any,
      },
    });

    await jobQueue.add(
      'apex-git-sync',
      {
        jobId: job.id,
        serviceId: service.id,
        direction: 'import',
        ...data,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'apex_git_import', appIds: data.appIds },
    });

    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});

// --- Lifecycle management ---

const updateSchema = z.object({
  component: z.enum(['apex', 'ords', 'tomcat', 'oracle']),
  targetVersion: z.string().min(1),
  preBackup: z.boolean().optional().default(true),
});

const workspaceSchema = z.object({
  workspaceName: z.string().min(1),
  devUsername: z.string().optional(),
  devPassword: z.string().optional(),
  devEmail: z.string().optional(),
});

// GET /:id/apex/versions
apexRouter.get('/:id/apex/versions', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const versions = await getInstalledVersions(serviceId);
    res.json({ versions });
  } catch (err) {
    next(err);
  }
});

// POST /:id/apex/update
apexRouter.post('/:id/apex/update', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const data = updateSchema.parse(req.body);

    const job = await jobRepository.create({
      data: {
        type: 'APEX_UPDATE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: data as any,
      },
    });

    await jobQueue.add(
      'apex-update',
      {
        jobId: job.id,
        serviceId: service.id,
        ...data,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: {
        operation: 'apex_update',
        component: data.component,
        targetVersion: data.targetVersion,
      },
    });

    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});

// GET /:id/apex/workspaces
apexRouter.get('/:id/apex/workspaces', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const workspaces = await listWorkspaces(serviceId);
    res.json({ workspaces });
  } catch (err) {
    next(err);
  }
});

// POST /:id/apex/workspaces
apexRouter.post('/:id/apex/workspaces', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const data = workspaceSchema.parse(req.body);

    const job = await jobRepository.create({
      data: {
        type: 'APEX_WORKSPACE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: { action: 'create', ...data } as any,
      },
    });

    await jobQueue.add(
      'apex-workspace',
      {
        jobId: job.id,
        serviceId: service.id,
        action: 'create',
        ...data,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'apex_workspace_create', workspaceName: data.workspaceName },
    });

    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});

// DELETE /:id/apex/workspaces/:name
apexRouter.delete(
  '/:id/apex/workspaces/:name',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;
      const workspaceName = (req.params as Record<string, string>).name;
      const service = await serviceRepository.findUnique({ where: { id: serviceId } });
      if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
      if (!isApexService(service))
        throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

      const job = await jobRepository.create({
        data: {
          type: 'APEX_WORKSPACE',
          orgId: service.orgId,
          serviceId: service.id,
          serverId: service.serverId,
          triggeredById: req.user!.userId,
          payload: { action: 'delete', workspaceName } as any,
        },
      });

      await jobQueue.add(
        'apex-workspace',
        {
          jobId: job.id,
          serviceId: service.id,
          action: 'delete',
          workspaceName,
        },
        { attempts: 1 }
      );

      await auditRequest(req, {
        action: 'SERVICE_UPDATED',
        resource: 'service',
        resourceId: service.id,
        details: { operation: 'apex_workspace_delete', workspaceName },
      });

      res.status(202).json({ job });
    } catch (err) {
      next(err);
    }
  }
);

// --- Log aggregation ---

// GET /:id/apex/health — latest APEX deep health check result for this service.
// Service-scoped alternative to the platform-admin /api/monitoring endpoints.
apexRouter.get('/:id/apex/health', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const health = await healthCheckResultRepository.findFirst({
      where: { targetType: 'SERVICE', targetId: service.id, targetName: { endsWith: '(deep)' } },
      orderBy: { checkedAt: 'desc' },
    });

    res.json({ health });
  } catch (err) {
    next(err);
  }
});

const logsQuerySchema = z.object({
  source: z.enum(['tomcat', 'ords', 'oracle-alert']).optional(),
  level: z.enum(['DEBUG', 'INFO', 'WARN', 'ERROR']).optional(),
  from: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional().default(200),
});

// GET /:id/apex/logs
apexRouter.get('/:id/apex/logs', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const query = logsQuerySchema.parse(req.query);

    const logs = await serviceLogRepository.findMany({
      where: {
        serviceId: service.id,
        ...(query.source ? { source: query.source } : {}),
        ...(query.level ? { level: query.level } : {}),
        ...(query.from ? { loggedAt: { gte: new Date(query.from) } } : {}),
      },
      orderBy: { loggedAt: 'desc' },
      take: query.limit,
    });

    res.json({ logs });
  } catch (err) {
    next(err);
  }
});

const liveLogsQuerySchema = z.object({
  source: z.enum(['tomcat', 'ords', 'oracle-alert']).optional().default('tomcat'),
  lines: z.coerce.number().int().min(1).max(1000).optional().default(100),
});

// GET /:id/apex/logs/live
apexRouter.get('/:id/apex/logs/live', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const query = liveLogsQuerySchema.parse(req.query);
    const { resolveApexTargets, runOnDb, runOnWeb } = await import('../../services/apex/common.js');
    const targets = await resolveApexTargets(service);

    let result: { stdout: string; stderr: string };
    if (query.source === 'oracle-alert') {
      result = await runOnDb(
        targets,
        `sudo -u oracle bash -c "source /etc/profile.d/oracle.sh 2>/dev/null || true; tail -n ${query.lines} \\$(ls -t \\$ORACLE_BASE/diag/rdbms/*/trace/alert_*.log | head -1)"`,
        { timeout: 30000 }
      );
    } else {
      result = await runOnWeb(
        targets,
        `journalctl -u ${query.source} -n ${query.lines} --no-pager 2>/dev/null`,
        { timeout: 30000 }
      );
    }

    res.json({
      source: query.source,
      lines: result.stdout.split('\n').filter((line) => line.trim().length > 0),
    });
  } catch (err) {
    next(err);
  }
});

// --- EM Express ---

const emExpressSchema = z.object({
  enabled: z.boolean(),
});

// GET /:id/apex/em-express
apexRouter.get('/:id/apex/em-express', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const { resolveApexTargets, runOnDb, uploadRuntimeScript } =
      await import('../../services/apex/common.js');
    const targets = await resolveApexTargets(service);
    await uploadRuntimeScript(targets, 'em-express.sh', '/tmp/em-express.sh');
    const result = await runOnDb(targets, 'sudo bash /tmp/em-express.sh status', {
      timeout: 60000,
    });

    const ports = [...result.stdout.matchAll(/port:\s*(\d+)/g)].map((m) => parseInt(m[1], 10));
    res.json({ enabled: ports.some((p) => p > 0), ports, output: result.stdout.trim() });
  } catch (err) {
    next(err);
  }
});

// POST /:id/apex/em-express
apexRouter.post('/:id/apex/em-express', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const data = emExpressSchema.parse(req.body);

    const { resolveApexTargets, runOnDb, uploadRuntimeScript } =
      await import('../../services/apex/common.js');
    const targets = await resolveApexTargets(service);
    await uploadRuntimeScript(targets, 'em-express.sh', '/tmp/em-express.sh');
    const result = await runOnDb(
      targets,
      `sudo bash /tmp/em-express.sh ${data.enabled ? 'enable' : 'disable'}`,
      { timeout: 60000 }
    );

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'apex_em_express', enabled: data.enabled },
    });

    res.json({ enabled: data.enabled, output: result.stdout.trim() });
  } catch (err) {
    next(err);
  }
});

// --- Security: SSL / SSO / WAF ---

// GET /:id/apex/security — aggregate status for the security panel
apexRouter.get('/:id/apex/security', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const config = (service.config as Record<string, unknown>) ?? {};

    // REQUIRE_HTTPS via SSH (best-effort — panel still renders without it)
    let requireHttps: string | null = null;
    try {
      const { resolveApexTargets, runOnDb, uploadRuntimeScript } =
        await import('../../services/apex/common.js');
      const targets = await resolveApexTargets(service);
      await uploadRuntimeScript(targets, 'apex-https-hardening.sh', '/tmp/apex-https-hardening.sh');
      const result = await runOnDb(targets, 'bash /tmp/apex-https-hardening.sh status', {
        timeout: 60000,
      });
      const match = result.stdout.match(/REQUIRE_HTTPS=(\w+)/);
      requireHttps = match ? match[1] : null;
    } catch {
      requireHttps = null;
    }

    res.json({
      ssl: { hostname: (config.hostname as string) ?? null, requireHttps },
      sso: config.apexSso ?? null,
      waf: (config.waf as object) ?? { enabled: false },
    });
  } catch (err) {
    next(err);
  }
});

// POST /:id/apex/ssl/harden — set APEX REQUIRE_HTTPS = Y
apexRouter.post('/:id/apex/ssl/harden', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const { resolveApexTargets, runOnDb, uploadRuntimeScript } =
      await import('../../services/apex/common.js');
    const targets = await resolveApexTargets(service);
    await uploadRuntimeScript(targets, 'apex-https-hardening.sh', '/tmp/apex-https-hardening.sh');
    const result = await runOnDb(targets, 'bash /tmp/apex-https-hardening.sh enable', {
      timeout: 60000,
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'apex_ssl_harden' },
    });

    res.json({ output: result.stdout.trim() });
  } catch (err) {
    next(err);
  }
});

const ssoConfigureSchema = z.object({
  workspace: z
    .string()
    .min(1)
    .regex(/^[A-Za-z0-9_-]+$/, 'Workspace name may only contain letters, digits, _ and -'),
});

// POST /:id/apex/sso/keycloak
apexRouter.post('/:id/apex/sso/keycloak', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const data = ssoConfigureSchema.parse(req.body);
    const { configureKeycloakSso } = await import('../../services/apex/sso.js');
    const state = await configureKeycloakSso(service.id, data);

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: {
        operation: 'apex_sso_configure',
        workspace: data.workspace,
        clientId: state.clientId,
      },
    });

    res.json({ sso: state });
  } catch (err) {
    next(err);
  }
});

// DELETE /:id/apex/sso/keycloak
apexRouter.delete(
  '/:id/apex/sso/keycloak',
  requireServiceAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;
      const service = await serviceRepository.findUnique({ where: { id: serviceId } });
      if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
      if (!isApexService(service))
        throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

      const { removeKeycloakSso } = await import('../../services/apex/sso.js');
      const result = await removeKeycloakSso(service.id);

      await auditRequest(req, {
        action: 'SERVICE_UPDATED',
        resource: 'service',
        resourceId: service.id,
        details: { operation: 'apex_sso_revert' },
      });

      res.json({ output: result.output });
    } catch (err) {
      next(err);
    }
  }
);

const wafSchema = z.object({
  enabled: z.boolean(),
  average: z.number().int().min(1).max(100000).optional().default(100),
  burst: z.number().int().min(1).max(100000).optional().default(50),
});

// PATCH /:id/apex/waf — persist WAF config; Traefik picks it up on the next
// HTTP-provider poll of /api/traefik/config (rateLimit + inFlightReq +
// security headers middlewares on the apex routers).
apexRouter.patch('/:id/apex/waf', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const data = wafSchema.parse(req.body);
    const currentConfig = (service.config as Record<string, unknown>) ?? {};
    await serviceRepository.update({
      where: { id: service.id },
      data: { config: { ...currentConfig, waf: data } },
    });

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { operation: 'apex_waf_update', ...data },
    });

    res.json({ waf: data });
  } catch (err) {
    next(err);
  }
});

// --- Restore drill ---

// GET /:id/apex/backups — service-scoped backup list. Unlike /api/backups
// (platform-admin only, no service filter), this is usable from the service
// detail page by org members.
apexRouter.get('/:id/apex/backups', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const rows = await backupRepository.findMany({
      where: {
        type: { in: ['ORACLE_EXPDB', 'APEX_EXPORT'] },
        metadata: { path: ['serviceId'], equals: service.id },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });

    res.json({
      backups: rows.map((b) => ({
        id: b.id,
        type: b.type,
        status: b.status,
        createdAt: b.createdAt,
        sizeBytes: b.sizeBytes?.toString() ?? null,
        storagePath: b.storagePath,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// POST /:id/apex/backup/drill — restore the latest completed expdp backup
// into throwaway <schema>_DRILL users to prove restorability.
apexRouter.post('/:id/apex/backup/drill', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!isApexService(service)) throw new AppError(400, 'Not an APEX service', 'INVALID_SERVICE');

    const job = await jobRepository.create({
      data: {
        type: 'APEX_BACKUP_DRILL',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: { serviceId: service.id } as any,
      },
    });

    await jobQueue.add(
      'apex-backup-drill',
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
      details: { operation: 'apex_backup_drill' },
    });

    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});
