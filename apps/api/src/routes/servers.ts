import { jobRepository } from '../repositories/job.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { providerRepository } from '../repositories/provider.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { vmSnapshotScheduleRepository } from '../repositories/vmSnapshotSchedule.js';
import { Router } from 'express';
import { z } from 'zod';
import { jobQueue } from '../lib/queue.js';
import { authenticate, requireResourceScope } from '../middleware/auth.js';
import { requireOrg, requireServerAccess } from '../middleware/rbac.js';
import { AppError } from '../middleware/error.js';
import { auditRequest } from '../services/audit.js';
import { createProvider } from '../providers/registry.js';
import { checkPlanLimit } from '../services/license.js';
import { parsePagination } from '../lib/pagination.js';

export const serversRouter: Router = Router();

serversRouter.use(authenticate);
serversRouter.use(requireResourceScope('servers'));

// F-P2-003: only accept literal IPv4 or IPv6 addresses; reject hostnames and
// command-injection payloads in the IP field.
const IP_ADDRESS_REGEX =
  /^(?:(?:25[0-5]|2[0-4]\d|1?\d{1,2})\.){3}(?:25[0-5]|2[0-4]\d|1?\d{1,2})$|^(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$/;

const createServerSchema = z.object({
  orgId: z.string(),
  providerId: z.string(),
  name: z.string().min(1).max(100),
  ipAddress: z.string().regex(IP_ADDRESS_REGEX, 'ipAddress must be a valid IPv4 or IPv6 address'),
  sshUser: z.string().default('root'),
  region: z.string().max(50).optional(),
});

// List servers for org
serversRouter.get('/org/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const { skip, take } = parsePagination(req.query as Record<string, unknown>);

    const [servers, total] = await Promise.all([
      serverRepository.findMany({
        where: { orgId },
        include: {
          provider: { select: { id: true, name: true, type: true } },
          containerHost: {
            select: {
              id: true,
              name: true,
              status: true,
              ipAddress: true,
              portRangeStart: true,
              portRangeEnd: true,
            },
          },
          _count: { select: { services: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      serverRepository.count({ where: { orgId } }),
    ]);

    res.json({ servers, total });
  } catch (err) {
    next(err);
  }
});

// Get single server
serversRouter.get('/:id', requireServerAccess('VIEWER'), async (req, res, next) => {
  try {
    const server = await serverRepository.findUnique({
      where: { id: (req.params as Record<string, string>).id },
      include: {
        provider: { select: { id: true, name: true, type: true } },
        services: { orderBy: { createdAt: 'desc' } },
        jobs: { take: 10, orderBy: { createdAt: 'desc' } },
      },
    });

    if (!server) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    res.json({ server });
  } catch (err) {
    next(err);
  }
});

// Update server cost
serversRouter.patch('/:id/cost', requireServerAccess('ADMIN'), async (req, res, next) => {
  try {
    const serverId = (req.params as Record<string, string>).id;
    const schema = z.object({
      costPerHour: z.number().min(0),
      costCurrency: z.string().min(1).max(3),
    });
    const { costPerHour, costCurrency } = schema.parse(req.body);

    const server = await serverRepository.update({
      where: { id: serverId },
      data: { costPerHour, costCurrency },
    });

    await auditRequest(req, {
      action: 'SERVER_UPDATED',
      resource: 'server',
      resourceId: server.id,
      details: { costPerHour, costCurrency },
    });

    res.json({ id: server.id, costPerHour: server.costPerHour, costCurrency: server.costCurrency });
  } catch (err) {
    next(err);
  }
});

// Trigger disk cleanup job on a server
serversRouter.post('/:id/cleanup', requireServerAccess('ADMIN'), async (req, res, next) => {
  try {
    const serverId = (req.params as Record<string, string>).id;
    const server = await serverRepository.findUnique({ where: { id: serverId } });
    if (!server) throw new AppError(404, 'Server not found', 'NOT_FOUND');

    const job = await jobRepository.create({
      data: {
        orgId: server.orgId,
        type: 'SERVER_DISK_CLEANUP',
        serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('server-disk-cleanup', { jobId: job.id, serverId }, { attempts: 1 });

    await auditRequest(req, {
      action: 'SERVER_UPDATED',
      resource: 'server',
      resourceId: server.id,
      details: { diskCleanup: true },
    });

    res.json({ success: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// VM snapshot schedules for a server
serversRouter.get(
  '/:id/snapshot-schedules',
  requireServerAccess('VIEWER'),
  async (req, res, next) => {
    try {
      const serverId = (req.params as Record<string, string>).id;
      const schedules = await vmSnapshotScheduleRepository.findMany({
        where: { serverId },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ schedules });
    } catch (err) {
      next(err);
    }
  }
);

serversRouter.post(
  '/:id/snapshot-schedules',
  requireServerAccess('ADMIN'),
  async (req, res, next) => {
    try {
      const serverId = (req.params as Record<string, string>).id;
      const body = z
        .object({
          vmId: z.number().int(),
          name: z.string().min(1),
          cronExpression: z.string().min(1),
          retentionCount: z.number().int().min(1).default(3),
        })
        .parse(req.body);

      const schedule = await vmSnapshotScheduleRepository.create({ data: { serverId, ...body } });
      res.status(201).json({ schedule });
    } catch (err) {
      next(err);
    }
  }
);

serversRouter.delete(
  '/:id/snapshot-schedules/:scheduleId',
  requireServerAccess('ADMIN'),
  async (req, res, next) => {
    try {
      await vmSnapshotScheduleRepository.delete({
        where: { id: (req.params as Record<string, string>).scheduleId },
      });
      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  }
);

// Rotate SSH key for a server
serversRouter.post('/:id/rotate-ssh-key', requireServerAccess('ADMIN'), async (req, res, next) => {
  try {
    const serverId = (req.params as Record<string, string>).id;
    const server = await serverRepository.findUnique({ where: { id: serverId } });
    if (!server) throw new AppError(404, 'Server not found', 'NOT_FOUND');

    const job = await jobRepository.create({
      data: {
        orgId: server.orgId,
        type: 'SERVER_SSH_KEY_ROTATION',
        serverId,
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('server-ssh-key-rotation', { jobId: job.id, serverId }, { attempts: 1 });

    await auditRequest(req, {
      action: 'SERVER_UPDATED',
      resource: 'server',
      resourceId: server.id,
      details: { sshKeyRotated: true },
    });

    res.json({ success: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// Toggle maintenance mode for a server
serversRouter.patch('/:id/maintenance', requireServerAccess('ADMIN'), async (req, res, next) => {
  try {
    const serverId = (req.params as Record<string, string>).id;
    const schema = z.object({ enabled: z.boolean() });
    const { enabled } = schema.parse(req.body);

    const server = await serverRepository.update({
      where: { id: serverId },
      data: { maintenanceMode: enabled },
    });

    await auditRequest(req, {
      action: 'SERVER_UPDATED',
      resource: 'server',
      resourceId: server.id,
      details: { maintenanceMode: enabled },
    });

    res.json({ id: server.id, maintenanceMode: server.maintenanceMode });
  } catch (err) {
    next(err);
  }
});

// List VMs available on this server (for adoption)
serversRouter.get('/:id/vms', requireServerAccess('VIEWER'), async (req, res, next) => {
  try {
    const server = await serverRepository.findUnique({
      where: { id: (req.params as Record<string, string>).id },
      include: { provider: true },
    });

    if (!server) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    if (server.provider.type !== 'PROXMOX') {
      throw new AppError(
        400,
        'VM listing is only supported for Proxmox servers',
        'UNSUPPORTED_PROVIDER'
      );
    }

    const infra = createProvider(
      server.provider.type,
      server.provider.credentials as Record<string, unknown>
    );
    try {
      const vms = await infra.listVMs(server.name);

      // Exclude VMs that are already adopted as services
      const adoptedVmIds = new Set(
        (
          await serviceRepository.findMany({
            where: { serverId: server.id, vmId: { not: null } },
            select: { vmId: true },
          })
        )
          .map((s) => s.vmId)
          .filter((id): id is number => id !== null)
      );

      const available = vms
        .filter((vm) => !adoptedVmIds.has(Number(vm.id)))
        .map((vm) => ({
          id: vm.id,
          name: vm.name,
          status: vm.status,
          type: vm.type,
          node: vm.node,
          cores: vm.cpus,
          memoryMB: Math.round(vm.maxMem / 1024 / 1024),
        }));

      res.json({ vms: available });
    } finally {
      infra.disconnect();
    }
  } catch (err) {
    next(err);
  }
});

// Create server
serversRouter.post('/', async (req, res, next) => {
  try {
    const data = createServerSchema.parse(req.body);

    // Verify org access
    const member = await orgMemberRepository.findUnique({
      where: { orgId_userId: { orgId: data.orgId, userId: req.user!.userId } },
    });

    if (!member || !['OWNER', 'ADMIN', 'MEMBER'].includes(member.role)) {
      throw new AppError(403, 'Insufficient permissions', 'FORBIDDEN');
    }

    // Verify provider belongs to org
    const provider = await providerRepository.findUnique({
      where: { id: data.providerId },
    });

    if (!provider || provider.orgId !== data.orgId) {
      throw new AppError(400, 'Invalid provider', 'INVALID_PROVIDER');
    }

    const planCheck = await checkPlanLimit(data.orgId, 'servers');
    if (!planCheck.allowed) {
      throw new AppError(
        403,
        `Server limit reached for current plan (${planCheck.current}/${planCheck.limit})`,
        'PLAN_LIMIT_EXCEEDED'
      );
    }

    const server = await serverRepository.create({
      data: {
        orgId: data.orgId,
        providerId: data.providerId,
        name: data.name,
        ipAddress: data.ipAddress,
        sshUser: data.sshUser,
        region: data.region,
        status: 'PENDING',
      },
    });

    await auditRequest(req, {
      action: 'SERVER_CREATED',
      resource: 'server',
      resourceId: server.id,
      details: { name: data.name, ipAddress: data.ipAddress },
    });

    res.status(201).json({ server });
  } catch (err) {
    next(err);
  }
});

// Delete server
serversRouter.delete('/:id', requireServerAccess('ADMIN'), async (req, res, next) => {
  try {
    const serverId = (req.params as Record<string, string>).id;

    const server = await serverRepository.findUnique({
      where: { id: serverId },
      include: { _count: { select: { services: true } } },
    });

    if (!server) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    if (server._count.services > 0) {
      throw new AppError(400, 'Cannot delete server with active services', 'HAS_SERVICES');
    }

    await serverRepository.delete({ where: { id: serverId } });

    await auditRequest(req, {
      action: 'SERVER_DELETED',
      resource: 'server',
      resourceId: serverId,
      details: { name: server.name },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Adopt server
serversRouter.post('/:id/adopt', requireServerAccess('MEMBER'), async (req, res, next) => {
  try {
    const serverId = (req.params as Record<string, string>).id;

    const server = await serverRepository.findUnique({ where: { id: serverId } });
    if (!server) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    const job = await jobRepository.create({
      data: {
        type: 'ADOPT_SERVER',
        orgId: server.orgId,
        serverId: server.id,
        triggeredById: req.user!.userId,
        payload: {},
      },
    });

    await jobQueue.add('adopt-server', {
      jobId: job.id,
      serverId: server.id,
    });

    await serverRepository.update({
      where: { id: server.id },
      data: { status: 'CONNECTING' },
    });

    await auditRequest(req, {
      action: 'SERVER_ADOPTED',
      resource: 'server',
      resourceId: server.id,
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Harden server
serversRouter.post('/:id/harden', requireServerAccess('ADMIN'), async (req, res, next) => {
  try {
    const serverId = (req.params as Record<string, string>).id;

    const server = await serverRepository.findUnique({ where: { id: serverId } });
    if (!server) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    if (server.status !== 'CONNECTED' && server.status !== 'READY') {
      throw new AppError(400, 'Server must be connected before hardening', 'INVALID_STATUS');
    }

    const job = await jobRepository.create({
      data: {
        type: 'HARDEN_SERVER',
        orgId: server.orgId,
        serverId: server.id,
        triggeredById: req.user!.userId,
        payload: req.body.options || {},
      },
    });

    await jobQueue.add('harden-server', {
      jobId: job.id,
      serverId: server.id,
      playbook: req.body.playbook || 'proxmox',
    });

    await serverRepository.update({
      where: { id: server.id },
      data: { status: 'HARDENING' },
    });

    await auditRequest(req, {
      action: 'SERVER_HARDENED',
      resource: 'server',
      resourceId: server.id,
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Get server stats
serversRouter.get('/:id/stats', requireServerAccess('VIEWER'), async (req, res, next) => {
  try {
    const server = await serverRepository.findUnique({
      where: { id: (req.params as Record<string, string>).id },
      select: {
        cpuCores: true,
        memoryMB: true,
        diskGB: true,
        cpuUsage: true,
        memoryUsage: true,
        diskUsage: true,
        lastSyncAt: true,
      },
    });

    if (!server) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    res.json({ stats: server });
  } catch (err) {
    next(err);
  }
});
