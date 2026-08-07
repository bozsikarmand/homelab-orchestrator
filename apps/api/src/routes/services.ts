import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { Prisma } from '../generated/prisma/client.js';
import { jobQueue } from '../lib/queue.js';
import { authenticate } from '../middleware/auth.js';
import { requireOrg, requireServiceAccess } from '../middleware/rbac.js';
import { AppError } from '../middleware/error.js';
import { auditRequest } from '../services/audit.js';
import { decrypt } from '../services/config.js';
import { getOpenBaoClient } from '../services/openbao.js';
import { createProvider } from '../providers/registry.js';
import multer from 'multer';
import { readFileSync, unlinkSync } from 'fs';
import { Client as SSHClient } from 'ssh2';
import {
  listInstalledPlugins,
  installPlugin,
  uninstallPlugin,
  uninstallAllPlugins,
  type SshTarget,
} from '../services/game-plugins.js';
import { listWarps, detectBluemap, getCachedWarps } from '../services/game-warps.js';
import type { Warp } from '../services/game-warps.js';
import {
  listWhitelist,
  addWhitelist,
  removeWhitelist,
  getWhitelistEnabled,
  setWhitelistEnabled,
} from '../services/game-whitelist.js';
import { getOnlinePlayers, teleportPlayerToWarp, bringEntitiesToPlayer, teleportPlayerToCoords, rconCli } from '../services/game-rcon.js';

const upload = multer({ dest: '/tmp/uploads/', limits: { fileSize: 100 * 1024 * 1024 } }); // 100MB max

export const servicesRouter: Router = Router();

servicesRouter.use(authenticate);

const deployServiceSchema = z.object({
  orgId: z.string(),
  serverId: z.string(),
  catalogSlug: z.string().min(1),
  name: z.string().min(1).max(100),
  config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
  provisioningMode: z.enum(['vm', 'container']).optional(),
  containerHostId: z.string().optional(),
});

/**
 * Determine whether a service should expose game-server management features.
 * This includes real game-server deployments and imported VMs that were
 * originally game servers (e.g. a Minecraft VM adopted as imported-vm).
 */
function isGameServerService(service: { catalogSlug: string; config: unknown }): boolean {
  if (service.catalogSlug === 'game-server') return true;
  if (service.catalogSlug === 'imported-vm') {
    const cfg = service.config as Record<string, unknown> | null;
    return cfg?.service_type === 'minecraft' || typeof cfg?.game_type === 'string';
  }
  return false;
}

function isMinecraftService(service: { catalogSlug: string; config: unknown }): boolean {
  const cfg = service.config as Record<string, unknown> | null;
  if (service.catalogSlug === 'game-server') {
    return typeof cfg?.game_type === 'string' && (cfg.game_type as string).startsWith('minecraft-');
  }
  if (service.catalogSlug === 'imported-vm') {
    return cfg?.service_type === 'minecraft' || (typeof cfg?.game_type === 'string' && (cfg.game_type as string).startsWith('minecraft-'));
  }
  return false;
}

/**
 * Identify the orchestrator's own IP from its API URL so the orchestrator VM
 * is not listed as a regular managed service.
 */
function getOrchestratorIp(): string | null {
  try {
    const url = process.env.ORCHESTRATOR_API_URL;
    if (url) {
      return new URL(url).hostname;
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

// List services for org
servicesRouter.get('/org/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const { serverId } = req.query;

    const where: Record<string, unknown> = { orgId };
    if (serverId) where.serverId = serverId;

    const services = await prisma.service.findMany({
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
    });

    // Flatten: attach activeJobId to each service
    // Filter out the orchestrator VM so it cannot manage itself as a service.
    const orchestratorIp = getOrchestratorIp();
    const result = services
      .filter((s) => s.ipAddress !== orchestratorIp)
      .map((s) => ({
        ...s,
        activeJobId: s.jobs[0]?.id ?? null,
        jobs: undefined,
      }));

    res.json({ services: result });
  } catch (err) {
    next(err);
  }
});

// Get single service
servicesRouter.get('/:id', requireServiceAccess('VIEWER'), async (req, res, next) => {
  try {
    const service = await prisma.service.findUnique({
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
servicesRouter.post('/', async (req, res, next) => {
  try {
    const data = deployServiceSchema.parse(req.body);

    // Verify org access
    const member = await prisma.orgMember.findUnique({
      where: { orgId_userId: { orgId: data.orgId, userId: req.user!.userId } },
    });

    if (!member || !['OWNER', 'ADMIN', 'MEMBER'].includes(member.role)) {
      throw new AppError(403, 'Insufficient permissions', 'FORBIDDEN');
    }

    // Verify server belongs to org and is ready
    const server = await prisma.server.findUnique({
      where: { id: data.serverId },
    });

    if (!server || server.orgId !== data.orgId) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    if (server.status !== 'READY' && server.status !== 'CONNECTED') {
      throw new AppError(400, 'Server not ready for deployments', 'SERVER_NOT_READY');
    }

    // Resolve container host for container-mode deployments
    let containerHostId: string | undefined = data.containerHostId;
    if (data.provisioningMode === 'container') {
      if (!containerHostId) {
        const host = await prisma.containerHost.findUnique({
          where: { serverId: data.serverId },
        });
        if (!host) {
          throw new AppError(400, 'No container host found for the selected server', 'NO_CONTAINER_HOST');
        }
        containerHostId = host.id;
      } else {
        const host = await prisma.containerHost.findUnique({
          where: { id: containerHostId },
        });
        if (!host || host.orgId !== data.orgId) {
          throw new AppError(400, 'Selected container host not found', 'CONTAINER_HOST_NOT_FOUND');
        }
      }
    }

    // Prevent duplicate deploys of the same catalog service
    const existingDeploy = await prisma.service.findFirst({
      where: {
        orgId: data.orgId,
        catalogSlug: data.catalogSlug,
        status: { in: ['PENDING', 'DEPLOYING'] },
      },
    });
    if (existingDeploy) {
      throw new AppError(409, 'A deployment for this service is already in progress', 'DEPLOY_IN_PROGRESS');
    }

    const service = await prisma.service.create({
      data: {
        orgId: data.orgId,
        serverId: data.serverId,
        catalogSlug: data.catalogSlug,
        name: data.name,
        config: data.config as any,
        status: 'PENDING',
        provisioningMode: data.provisioningMode || 'vm',
        ...(containerHostId ? { containerHostId } : {}),
      },
    });

    const job = await prisma.job.create({
      data: {
        type: 'DEPLOY_SERVICE',
        orgId: data.orgId,
        serviceId: service.id,
        serverId: data.serverId,
        triggeredById: req.user!.userId,
        payload: { config: data.config } as any,
      },
    });

    await jobQueue.add('deploy-service', {
      jobId: job.id,
      serviceId: service.id,
      serverId: data.serverId,
      catalogSlug: data.catalogSlug,
      config: data.config,
    }, { attempts: 1 });

    await prisma.service.update({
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

// Adopt an existing VM as a service (terraform-less import)
const adoptVmSchema = z.object({
  orgId: z.string(),
  serverId: z.string(),
  vmId: z.number().int().min(1),
  name: z.string().min(1).max(100).optional(),
  ipAddress: z.string().optional(),
  serviceType: z.enum([
    'generic',
    'prometheus',
    'keycloak',
    'traefik',
    'openbao',
    'minecraft',
    'apex-web',
    'custom',
  ]).optional().default('generic'),
  customHostname: z.string().optional(),
  customPort: z.number().int().min(1).max(65535).optional(),
});

servicesRouter.post('/adopt', async (req, res, next) => {
  try {
    const data = adoptVmSchema.parse(req.body);

    // Verify org access
    const member = await prisma.orgMember.findUnique({
      where: { orgId_userId: { orgId: data.orgId, userId: req.user!.userId } },
    });

    if (!member || !['OWNER', 'ADMIN', 'MEMBER'].includes(member.role)) {
      throw new AppError(403, 'Insufficient permissions', 'FORBIDDEN');
    }

    const server = await prisma.server.findUnique({
      where: { id: data.serverId },
      include: { provider: true },
    });

    if (!server || server.orgId !== data.orgId) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    if (server.status !== 'READY' && server.status !== 'CONNECTED') {
      throw new AppError(400, 'Server not ready', 'SERVER_NOT_READY');
    }

    // Validate VM exists and fetch its name
    const infra = createProvider(server.provider.type, server.provider.credentials as Record<string, unknown>);
    let vmName: string;
    try {
      const vm = await infra.getVM(String(data.vmId));
      vmName = vm.name;
    } finally {
      infra.disconnect();
    }

    // Prevent duplicate adoption
    const existing = await prisma.service.findFirst({
      where: { serverId: data.serverId, vmId: data.vmId },
    });
    if (existing) {
      throw new AppError(409, 'VM already adopted as a service', 'ALREADY_ADOPTED');
    }

    const serviceConfig: Record<string, unknown> = {
      vm_id: data.vmId,
      service_type: data.serviceType,
      ...(data.ipAddress ? { ip_address: data.ipAddress } : {}),
      ...(data.serviceType === 'custom'
        ? {
            custom_hostname: data.customHostname,
            custom_port: data.customPort,
          }
        : {}),
    };

    const service = await prisma.service.create({
      data: {
        orgId: data.orgId,
        serverId: data.serverId,
        catalogSlug: 'imported-vm',
        name: data.name || vmName,
        config: serviceConfig as any,
        status: 'PENDING',
      },
    });

    const job = await prisma.job.create({
      data: {
        type: 'DEPLOY_SERVICE',
        orgId: data.orgId,
        serviceId: service.id,
        serverId: data.serverId,
        triggeredById: req.user!.userId,
        payload: { config: service.config } as any,
      },
    });

    await jobQueue.add('deploy-service', {
      jobId: job.id,
      serviceId: service.id,
      serverId: data.serverId,
      catalogSlug: 'imported-vm',
      config: service.config,
    }, { attempts: 1 });

    await prisma.service.update({
      where: { id: service.id },
      data: { status: 'DEPLOYING' },
    });

    await auditRequest(req, {
      action: 'SERVICE_DEPLOYED',
      resource: 'service',
      resourceId: service.id,
      details: { vmId: data.vmId, name: service.name },
    });

    res.status(201).json({ service, job });
  } catch (err) {
    next(err);
  }
});

// Get service credentials (encrypted, admin only)
servicesRouter.get('/:id/credentials', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const service = await prisma.service.findUnique({
      where: { id: serviceId },
      select: { credentials: true, secretsBackend: true, catalogSlug: true },
    });

    if (!service) {
      throw new AppError(404, 'Service not found', 'NOT_FOUND');
    }

    let credentials: Record<string, any> | null = null;
    const isOpenBaoService = service.catalogSlug === 'openbao';

    if (isOpenBaoService && service.credentials) {
      // OpenBao bootstrap: its own credentials are stored locally (it can't read from itself)
      credentials = JSON.parse(decrypt(service.credentials));
    } else {
      // All other services: read exclusively from OpenBao
      const bao = await getOpenBaoClient();
      if (!bao) {
        res.json({ credentials: null, backend: 'openbao', error: 'OpenBao not configured' });
        return;
      }
      const secrets = await bao.readServiceSecrets(service.catalogSlug, serviceId);
      if (secrets) {
        const configSecrets: Record<string, string> = {};
        const postDeploySecrets: Record<string, any> = {};
        for (const [k, v] of Object.entries(secrets)) {
          if (k.startsWith('_postdeploy_')) {
            const key = k.replace('_postdeploy_', '');
            try { postDeploySecrets[key] = JSON.parse(v); } catch { postDeploySecrets[key] = v; }
          } else {
            configSecrets[k] = v;
          }
        }
        credentials = { ...postDeploySecrets, _passwords: configSecrets };
      }
    }

    if (!credentials) {
      res.json({ credentials: null, backend: isOpenBaoService ? 'local' : 'openbao' });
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
servicesRouter.delete('/:id', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await prisma.service.findUnique({ where: { id: serviceId } });
    if (!service) {
      throw new AppError(404, 'Service not found', 'NOT_FOUND');
    }

    if (service.status === 'RUNNING') {
      throw new AppError(400, 'Service is running. Stop it before destroying.', 'SERVICE_RUNNING');
    }

    const job = await prisma.job.create({
      data: {
        type: 'DESTROY_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: {},
      },
    });

    await jobQueue.add('destroy-service', {
      jobId: job.id,
      serviceId: service.id,
    }, { attempts: 1 });

    await prisma.service.update({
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
servicesRouter.post('/:id/start', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await prisma.service.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.status !== 'STOPPED') throw new AppError(400, 'Service is not stopped', 'INVALID_STATUS');

    const job = await prisma.job.create({
      data: {
        type: 'START_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('start-service', { jobId: job.id, serviceId: service.id });

    await auditRequest(req, { action: 'SERVICE_STARTED', resource: 'service', resourceId: service.id });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Stop service
servicesRouter.post('/:id/stop', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await prisma.service.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.status !== 'RUNNING') throw new AppError(400, 'Service is not running', 'INVALID_STATUS');

    const job = await prisma.job.create({
      data: {
        type: 'STOP_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('stop-service', { jobId: job.id, serviceId: service.id });

    await auditRequest(req, { action: 'SERVICE_STOPPED', resource: 'service', resourceId: service.id });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

const rotateCredentialsSchema = z.object({
  rotationType: z.enum(['database-root', 'openbao-service-token', 'kv-secret']).default('database-root'),
  path: z.string().optional(),
  key: z.string().optional(),
  newValue: z.string().optional(),
  policyName: z.string().optional(),
  displayName: z.string().optional(),
  ttl: z.string().optional(),
  tokenFilePath: z.string().optional(),
  vmTargets: z.array(z.object({
    ipAddress: z.string(),
    tokenFilePath: z.string().optional(),
    refreshScript: z.string().optional(),
    serviceName: z.string().optional(),
    jumpHost: z.string().optional(),
  })).optional(),
});

// Rotate credentials for a service
servicesRouter.post('/:id/rotate-credentials', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const body = rotateCredentialsSchema.parse(req.body);

    const service = await prisma.service.findUnique({
      where: { id: serviceId },
      include: { server: { include: { provider: true } } },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (service.status !== 'RUNNING') throw new AppError(400, 'Service must be running', 'INVALID_STATUS');

    const providerCreds = service.server.provider.credentials as Record<string, unknown> | null;
    const jumpHost = providerCreds?.sshJumpHost ? String(providerCreds.sshJumpHost) : undefined;

    const payload: Record<string, unknown> = {
      jobId: '', // filled below after job creation
      serviceId: service.id,
      rotationType: body.rotationType,
      jumpHost,
    };

    if (body.rotationType === 'kv-secret') {
      if (!body.path || !body.key) {
        throw new AppError(400, 'KV rotation requires path and key', 'INVALID_INPUT');
      }
      payload.path = body.path;
      payload.key = body.key;
      payload.newValue = body.newValue ?? '';
      payload.vmTargets = body.vmTargets ?? [{
        ipAddress: service.ipAddress || '',
        refreshScript: '/home/deploy/.local/bin/update-playit-env.sh',
        serviceName: 'playit',
      }].filter((t) => t.ipAddress);
    }

    if (body.rotationType === 'openbao-service-token') {
      if (!body.policyName || !body.displayName) {
        throw new AppError(400, 'Service token rotation requires policyName and displayName', 'INVALID_INPUT');
      }
      payload.policyName = body.policyName;
      payload.displayName = body.displayName;
      payload.ttl = body.ttl;
      payload.tokenFilePath = body.tokenFilePath;
      payload.vmTargets = body.vmTargets ?? [{
        ipAddress: service.ipAddress || '',
        tokenFilePath: body.tokenFilePath || '/home/deploy/.config/openbao-token',
        refreshScript: '/home/deploy/.local/bin/update-playit-env.sh',
        serviceName: 'playit',
      }].filter((t) => t.ipAddress);
    }

    const job = await prisma.job.create({
      data: {
        type: 'ROTATE_CREDENTIALS',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
        payload: payload as Prisma.InputJsonValue,
      },
    });

    payload.jobId = job.id;
    await jobQueue.add('rotate-credentials', payload);

    await auditRequest(req, {
      action: 'CREDENTIALS_ROTATED',
      resource: 'service',
      resourceId: service.id,
      details: { rotationType: body.rotationType },
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Restart service
servicesRouter.post('/:id/restart', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await prisma.service.findUnique({ where: { id: serviceId } });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

    const job = await prisma.job.create({
      data: {
        type: 'RESTART_SERVICE',
        orgId: service.orgId,
        serviceId: service.id,
        serverId: service.serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('restart-service', { jobId: job.id, serviceId: service.id });

    await auditRequest(req, { action: 'SERVICE_RESTARTED', resource: 'service', resourceId: service.id });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Update VM resources (CPU, RAM, disk)
servicesRouter.put('/:id/resources', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const schema = z.object({
      cores: z.number().min(1).max(32).optional(),
      memory: z.number().min(512).max(65536).optional(),
      diskSize: z.number().min(10).max(2000).optional(),
    });
    const config = schema.parse(req.body);

    const service = await prisma.service.findUnique({
      where: { id: serviceId },
      include: { server: { include: { provider: true } } },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!service.vmId) throw new AppError(400, 'Service has no VM', 'NO_VM');

    const infra = createProvider(
      service.server.provider.type,
      service.server.provider.credentials as Record<string, unknown>,
    );

    await infra.updateVM(String(service.vmId), config);
    infra.disconnect();

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: config,
    });

    res.json({ success: true, updated: config });
  } catch (err) {
    next(err);
  }
});

// Sync VM config from Proxmox (refresh orchestrator DB with current Proxmox state)
servicesRouter.post('/:id/sync', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;

    const service = await prisma.service.findUnique({
      where: { id: serviceId },
      include: { server: { include: { provider: true } } },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!service.vmId) throw new AppError(400, 'Service has no VM', 'NO_VM');

    const infra = createProvider(
      service.server.provider.type,
      service.server.provider.credentials as Record<string, unknown>,
    );

    const vm = await infra.getVM(String(service.vmId));
    const ip = await infra.getVMIP(String(service.vmId));
    infra.disconnect();

    // Update service record with current VM state
    const updateData: Record<string, unknown> = {};
    if (ip && ip !== service.ipAddress) updateData.ipAddress = ip;

    // Store VM config in outputs for UI display
    const currentOutputs = (service.outputs as Record<string, unknown>) || {};
    updateData.outputs = {
      ...currentOutputs,
      _vmConfig: {
        cores: vm.config.cores,
        memory: vm.config.memory,
        disks: vm.config.disks.map(d => ({ id: d.id, size: d.size })),
        status: vm.status,
      },
    };

    await prisma.service.update({ where: { id: serviceId }, data: updateData });

    res.json({
      vmConfig: {
        cores: vm.config.cores,
        sockets: vm.config.sockets,
        memory: vm.config.memory,
        disks: vm.config.disks,
        status: vm.status,
        ipAddress: ip,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Upload file to service VM (zip/tar.gz → extract to data dir)
servicesRouter.post('/:id/upload', requireServiceAccess('ADMIN'), upload.single('file'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const file = req.file;
    if (!file) throw new AppError(400, 'No file uploaded', 'NO_FILE');

    const service = await prisma.service.findUnique({
      where: { id: serviceId },
      include: { server: { include: { provider: true } } },
    });
    if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
    if (!service.ipAddress) throw new AppError(400, 'Service has no IP address', 'NO_IP');

    const creds = service.server.provider.credentials as Record<string, unknown>;
    const jumpHost = creds.sshJumpHost as string | undefined;
    const sshKeyPath = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
    const privateKey = readFileSync(sshKeyPath);

    const dataPath = isGameServerService(service) ? '/opt/game-server/data' : '/opt/service-data';
    const isZip = file.originalname.endsWith('.zip');
    const isTarGz = file.originalname.endsWith('.tar.gz') || file.originalname.endsWith('.tgz');

    if (!isZip && !isTarGz) {
      try { unlinkSync(file.path); } catch { /* cleanup */ }
      throw new AppError(400, 'Only .zip and .tar.gz files are supported', 'INVALID_FORMAT');
    }

    // Validate file magic bytes (not just extension)
    const fileData = readFileSync(file.path);
    const magic = fileData.subarray(0, 4);
    const isValidZip = isZip && magic[0] === 0x50 && magic[1] === 0x4B; // PK header
    const isValidGzip = isTarGz && magic[0] === 0x1F && magic[1] === 0x8B; // gzip header
    if (!isValidZip && !isValidGzip) {
      try { unlinkSync(file.path); } catch { /* cleanup */ }
      throw new AppError(400, 'Invalid file format — file header does not match extension', 'INVALID_FORMAT');
    }

    // Upload + extract via SSH
    await new Promise<void>((resolve, reject) => {
      const doUpload = (client: SSHClient) => {
        // Upload file
        client.sftp((err, sftp) => {
          if (err) { client.end(); reject(err); return; }

          const remotePath = `/tmp/upload-${Date.now()}${isZip ? '.zip' : '.tar.gz'}`;
          const ws = sftp.createWriteStream(remotePath);
          ws.on('close', () => {
            // Extract
            // -j flag strips directory paths from zip entries (prevents path traversal)
            // --no-absolute-filenames prevents tar from extracting absolute paths
            const extractCmd = isZip
              ? `cd ${dataPath} && sudo unzip -o -j ${remotePath} -d ${dataPath} && sudo rm ${remotePath}`
              : `cd ${dataPath} && sudo tar xzf ${remotePath} --no-absolute-filenames && sudo rm ${remotePath}`;

            client.exec(extractCmd, (err2, stream) => {
              if (err2) { client.end(); reject(err2); return; }
              stream.on('close', (code: number) => {
                // Restart game server
                client.exec('systemctl --user restart game-server', (err3, stream2) => {
                  if (err3) { client.end(); reject(err3); return; }
                  stream2.on('close', () => {
                    client.end();
                    resolve();
                  });
                });
              });
              stream.stderr.on('data', () => {});
            });
          });
          ws.on('error', (e: Error) => { client.end(); reject(e); });
          ws.end(fileData);
        });
      };

      const targetClient = new SSHClient();
      const connectOpts: any = {
        host: service.ipAddress,
        port: 22,
        username: 'deploy',
        privateKey,
        readyTimeout: 30000,
      };

      if (jumpHost) {
        const bastion = new SSHClient();
        bastion.on('ready', () => {
          bastion.forwardOut('127.0.0.1', 0, service.ipAddress!, 22, (err, stream) => {
            if (err) { bastion.end(); reject(err); return; }
            targetClient.on('ready', () => doUpload(targetClient));
            targetClient.on('error', (e) => { bastion.end(); reject(e); });
            targetClient.connect({ ...connectOpts, host: undefined, port: undefined, sock: stream });
          });
        });
        bastion.on('error', reject);
        const bastionUser = (creds.sshUsername as string) || 'root';
        bastion.connect({
          host: jumpHost.replace(/.*@/, ''),
          port: 22,
          username: bastionUser,
          privateKey,
          readyTimeout: 15000,
        });
        targetClient.on('close', () => bastion.end());
      } else {
        targetClient.on('ready', () => doUpload(targetClient));
        targetClient.on('error', reject);
        targetClient.connect(connectOpts);
      }
    });

    // Clean up temp file
    try { unlinkSync(file.path); } catch {}

    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: service.id,
      details: { upload: file.originalname, size: file.size },
    });

    res.json({ success: true, filename: file.originalname, size: file.size });
  } catch (err) {
    // Clean up temp file on error
    if (req.file?.path) try { unlinkSync(req.file.path); } catch {}
    next(err);
  }
});

// --- Game-server plugin/mod management ---
//
// These endpoints SSH directly to a running game-server VM, so they only make
// sense for catalogSlug === 'game-server' in RUNNING state.

async function loadGameServerForPlugins(serviceId: string): Promise<{ target: SshTarget; gameType?: string }> {
  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    include: { server: { include: { provider: true } } },
  });
  if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');
  if (!isGameServerService(service)) {
    throw new AppError(400, 'Plugin management is only available for game-server', 'NOT_GAME_SERVER');
  }
  if (!service.ipAddress) throw new AppError(400, 'Service has no IP address', 'NO_IP');
  if (service.status !== 'RUNNING') {
    throw new AppError(400, `Service must be RUNNING (current: ${service.status})`, 'NOT_RUNNING');
  }
  const creds = service.server.provider.credentials as Record<string, unknown>;
  const ip = service.ipAddress.includes('/') ? service.ipAddress.split('/')[0] : service.ipAddress;
  const cfg = (service.config as Record<string, unknown>) || {};
  const gameType = typeof cfg.game_type === 'string'
    ? cfg.game_type
    : cfg.service_type === 'minecraft'
      ? 'minecraft-paper'
      : undefined;
  return {
    target: { ip, jumpHost: creds.sshJumpHost ? String(creds.sshJumpHost) : undefined },
    gameType,
  };
}

// List installed plugin jars
servicesRouter.get('/:id/plugins', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { target } = await loadGameServerForPlugins(serviceId);
    const plugins = await listInstalledPlugins(target);
    res.json({ plugins });
  } catch (err) {
    next(err);
  }
});

// Install a plugin/mod from Spiget or Modrinth
const installPluginSchema = z.object({
  source: z.enum(['spiget', 'modrinth']),
  id: z.string().min(1).max(200),
});

servicesRouter.post('/:id/plugins', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { source, id } = installPluginSchema.parse(req.body);
    const { target, gameType } = await loadGameServerForPlugins(serviceId);
    const result = await installPlugin(target, source, id, { gameType });
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { pluginInstall: { source, id, filename: result.filename } },
    });
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
});

// Uninstall ALL plugin jars
servicesRouter.delete('/:id/plugins', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { target } = await loadGameServerForPlugins(serviceId);
    await uninstallAllPlugins(target);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { pluginUninstall: 'all' },
    });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// --- EssentialsX warps ---

// List warps saved by EssentialsX (/setwarp).
servicesRouter.get('/:id/warps', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { target } = await loadGameServerForPlugins(serviceId);
    const [warps, bluemap] = await Promise.all([
      listWarps(target),
      detectBluemap(target),
    ]);
    res.json({ warps, bluemap });
  } catch (err) {
    next(err);
  }
});

// --- Minecraft online players + warp teleport ---

// Currently online players, used by the warps panel to populate the
// "teleport as" dropdown. Cheap RCON `list` call.
servicesRouter.get('/:id/players', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { target } = await loadGameServerForPlugins(serviceId);
    const players = await getOnlinePlayers(target);
    res.json({ players });
  } catch (err) {
    next(err);
  }
});

const teleportSchema = z.object({
  player: z.string().min(1).max(32),
  warp: z.string().min(1).max(255),
});

// Teleport an in-game player to a saved EssentialsX warp from the UI.
// Goes through `essentials:warp` so the configured teleport-delay,
// cancel-after-move and cooldown all still apply — same as the player
// typing /warp <name> in chat.
servicesRouter.post('/:id/teleport', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { player, warp } = teleportSchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    const message = await teleportPlayerToWarp(target, player, warp);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { warpTeleport: { player, warp } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

const teleportCoordsSchema = z.object({
  player: z.string().min(1).max(32),
  x: z.number().finite(),
  z: z.number().finite(),
  dimension: z.enum(['overworld', 'the_nether', 'the_end']).optional(),
});

// Teleport a player to (X, Z) on the map. Uses `spreadplayers ... under`
// server-side so the landing spot is always the highest solid block —
// never inside a wall. See teleportPlayerToCoords() for details.
servicesRouter.post('/:id/teleport-coords', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { player, x, z, dimension } = teleportCoordsSchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    const message = await teleportPlayerToCoords(target, player, x, z, dimension);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { coordTeleport: { player, x, z, dimension: dimension ?? 'overworld' } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

const bringEntitySchema = z.object({
  player: z.string().min(1).max(32),
  entityType: z.string().min(1).max(64),
  radius: z.number().int().min(1).max(1000).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  fromX: z.number().finite().optional(),
  fromZ: z.number().finite().optional(),
});

// Teleport all entities of a given type within `radius` blocks of a player
// to that player — "bring my cows home" button. Uses the `execute at <player>
// run tp @e[...]` pattern so the search is relative to the player's position.
servicesRouter.post('/:id/bring-entity', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { player, entityType, radius, limit, fromX, fromZ } = bringEntitySchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    const message = await bringEntitiesToPlayer(target, player, entityType, radius, limit, fromX, fromZ);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { bringEntity: { player, entityType, radius: radius ?? 200, limit: limit ?? 50, fromX, fromZ } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

const giveSchema = z.object({
  player: z.string().min(1).max(32),
  item: z.string().min(1).max(255),
  count: z.number().int().min(1).max(64).default(1),
});

// Give an item to an online player via RCON `give`.
servicesRouter.post('/:id/give', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { player, item, count } = giveSchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    const message = await rconCli(target, 'give', player, item, String(count));
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { give: { player, item, count } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

// --- Minecraft whitelist ---
//
// Reads come from whitelist.json over SSH; writes go through `rcon-cli`
// inside the game-server container so changes apply immediately and the
// Mojang UUID lookup is handled by the server itself. ADMIN required to
// modify, MEMBER enough to read.

servicesRouter.get('/:id/whitelist', requireServiceAccess('MEMBER'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { target } = await loadGameServerForPlugins(serviceId);
    const [players, enabled] = await Promise.all([
      listWhitelist(target),
      getWhitelistEnabled(target),
    ]);
    res.json({ players, enabled });
  } catch (err) {
    next(err);
  }
});

const whitelistAddSchema = z.object({ name: z.string().min(1).max(32) });

servicesRouter.post('/:id/whitelist', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { name } = whitelistAddSchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    const message = await addWhitelist(target, name);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { whitelistAdd: { name } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

servicesRouter.delete('/:id/whitelist/:name', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;
    const { target } = await loadGameServerForPlugins(params.id);
    const message = await removeWhitelist(target, params.name);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: params.id,
      details: { whitelistRemove: { name: params.name } },
    });
    res.json({ success: true, message });
  } catch (err) {
    next(err);
  }
});

const whitelistToggleSchema = z.object({ enabled: z.boolean() });

servicesRouter.post('/:id/whitelist/toggle', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const serviceId = (req.params as Record<string, string>).id;
    const { enabled } = whitelistToggleSchema.parse(req.body);
    const { target } = await loadGameServerForPlugins(serviceId);
    await setWhitelistEnabled(target, enabled);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: serviceId,
      details: { whitelistToggle: { enabled } },
    });
    res.json({ success: true, enabled });
  } catch (err) {
    next(err);
  }
});

// --- Bluemap reverse proxy ---
//
// Bluemap exposes a static webapp on the game-server VM at port 8100. The
// orchestrator proxies it under /api/services/:id/bluemap/* so the iframe
// embedded on the service detail page can show map tiles without the user's
// browser needing direct LAN access to the VM.
// Build a Bluemap marker-set object that turns each warp in the named world
// into a POI on the live map. The id "warps" is used as the marker-set key
// so reloads replace it cleanly.
//
// We deliberately don't set `icon` or `anchor` — Bluemap silently drops the
// whole marker if the icon path can't be resolved against the web root, and
// the default POI icon (used when the field is omitted) is the right choice
// for warps anyway.
function warpsToMarkerSet(warps: Warp[], world: string) {
  const markers: Record<string, unknown> = {};
  for (const w of warps) {
    if (w.world !== world) continue;
    markers[`warp-${w.name}`] = {
      type: 'poi',
      label: w.name,
      position: { x: w.x, y: w.y, z: w.z },
      // Bluemap's PoiMarker.updateFromData spreads `data.classes` with
      // [...data.classes] without a null guard — leaving it out crashes the
      // marker manager with "can't access property Symbol.iterator" once a
      // second on every poll. Pass an empty array to keep it happy.
      classes: [],
      'min-distance': 0,
      'max-distance': 1_000_000,
    };
  }
  return {
    label: 'EssentialsX Warps',
    toggleable: true,
    'default-hidden': false,
    sorting: 0,
    markers,
  };
}

async function proxyBluemap(
  req: import('express').Request,
  res: import('express').Response,
): Promise<void> {
  const serviceId = (req.params as Record<string, string>).id;
  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    include: { server: { include: { provider: true } } },
  });
  if (!service || !isGameServerService(service) || !service.ipAddress) {
    res.status(404).send('Not Found');
    return;
  }
  const ip = service.ipAddress.includes('/') ? service.ipAddress.split('/')[0] : service.ipAddress;
  // Strip the /api/services/:id/bluemap prefix to get the path Bluemap expects.
  const prefix = `/api/services/${serviceId}/bluemap`;
  const subPath = req.originalUrl.startsWith(prefix)
    ? req.originalUrl.slice(prefix.length) || '/'
    : '/';
  const upstream = `http://${ip}:8100${subPath}`;

  // Detect a markers.json poll — Bluemap fetches this once a second from
  // every connected client to refresh live markers. We intercept these
  // responses and inject our EssentialsX warps as a marker set so each
  // saved warp shows up as a POI on the map.
  const markersMatch = subPath.match(/^\/maps\/([^/]+)\/live\/markers\.json$/);

  try {
    const upstreamRes = await fetch(upstream, {
      method: req.method,
      // Forward only safe headers — drop the orchestrator's auth cookie etc.
      headers: {
        accept: req.get('accept') || '*/*',
        'user-agent': 'orchestrator-bluemap-proxy',
        ...(req.get('range') ? { range: req.get('range') as string } : {}),
      },
    });

    // Helmet's global middleware sets X-Frame-Options: DENY which would
    // block the iframe from loading the bluemap UI even though it's a
    // same-origin request. Override to SAMEORIGIN so the orchestrator's
    // own ServiceDetail page can embed it, while still preventing other
    // sites from framing it. Same for the matching CSP frame-ancestors.
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");

    // Markers.json injection path: parse upstream JSON, merge in warps,
    // return enriched JSON. Skip Content-Length passthrough since the body
    // size changes; Express will compute it.
    if (markersMatch && upstreamRes.ok) {
      const world = decodeURIComponent(markersMatch[1]);
      const upstreamJson = (await upstreamRes.json().catch(() => ({}))) as Record<string, unknown>;
      try {
        const creds = service.server.provider.credentials as Record<string, unknown>;
        const target = { ip, jumpHost: creds.sshJumpHost ? String(creds.sshJumpHost) : undefined };
        const warps = await getCachedWarps(serviceId, target);
        if (warps.length > 0) {
          upstreamJson['warps'] = warpsToMarkerSet(warps, world);
        }
      } catch (err: any) {
        // SSH/cache failure — return upstream JSON unmodified rather than 500.
        console.warn(`[bluemap-markers] warp injection failed for ${serviceId}/${world}:`, err?.message || err);
      }
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.json(upstreamJson);
      return;
    }

    res.status(upstreamRes.status);
    // Pass through useful response headers; skip hop-by-hop ones.
    const passHeaders = ['content-type', 'content-length', 'cache-control', 'etag', 'last-modified', 'accept-ranges'];
    for (const h of passHeaders) {
      const v = upstreamRes.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    if (upstreamRes.body) {
      const reader = upstreamRes.body.getReader();
      // Stream chunks back to the client.
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
    }
    res.end();
  } catch (err: any) {
    res.status(502).send(`Bluemap upstream error: ${err.message}`);
  }
}

// Match the bluemap webapp root, and any sub-path under it (assets, tiles…)
const bluemapHandler: import('express').RequestHandler = async (req, res, next) => {
  try { await proxyBluemap(req, res); } catch (err) { next(err); }
};
servicesRouter.get('/:id/bluemap', requireServiceAccess('MEMBER'), bluemapHandler);
servicesRouter.get('/:id/bluemap/*splat', requireServiceAccess('MEMBER'), bluemapHandler);

// Uninstall a plugin jar by filename
servicesRouter.delete('/:id/plugins/:filename', requireServiceAccess('ADMIN'), async (req, res, next) => {
  try {
    const params = req.params as Record<string, string>;
    const { target } = await loadGameServerForPlugins(params.id);
    await uninstallPlugin(target, params.filename);
    await auditRequest(req, {
      action: 'SERVICE_UPDATED',
      resource: 'service',
      resourceId: params.id,
      details: { pluginUninstall: { filename: params.filename } },
    });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});
