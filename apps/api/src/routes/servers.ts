import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { jobQueue } from '../lib/queue.js';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/error.js';

export const serversRouter = Router();

// All routes require authentication
serversRouter.use(authenticate);

const createServerSchema = z.object({
  name: z.string().min(1).max(100),
  ipAddress: z.string().ip(),
  sshUser: z.string().default('root'),
  sshKeyPath: z.string().optional(),
  proxmoxEndpoint: z.string().url().optional(),
  proxmoxToken: z.string().optional(),
});

const updateServerSchema = createServerSchema.partial();

// List all servers
serversRouter.get('/', async (_req, res, next) => {
  try {
    const servers = await prisma.server.findMany({
      include: {
        _count: {
          select: { services: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ servers });
  } catch (err) {
    next(err);
  }
});

// Get single server
serversRouter.get('/:id', async (req, res, next) => {
  try {
    const server = await prisma.server.findUnique({
      where: { id: req.params.id },
      include: {
        services: {
          orderBy: { createdAt: 'desc' },
        },
        jobs: {
          take: 10,
          orderBy: { createdAt: 'desc' },
        },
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

// Create server
serversRouter.post('/', async (req, res, next) => {
  try {
    const data = createServerSchema.parse(req.body);

    const server = await prisma.server.create({
      data: {
        ...data,
        status: 'PENDING',
      },
    });

    res.status(201).json({ server });
  } catch (err) {
    next(err);
  }
});

// Update server
serversRouter.put('/:id', async (req, res, next) => {
  try {
    const data = updateServerSchema.parse(req.body);

    const server = await prisma.server.update({
      where: { id: req.params.id },
      data,
    });

    res.json({ server });
  } catch (err) {
    next(err);
  }
});

// Delete server
serversRouter.delete('/:id', async (req, res, next) => {
  try {
    const server = await prisma.server.findUnique({
      where: { id: req.params.id },
      include: { services: true },
    });

    if (!server) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    if (server.services.length > 0) {
      throw new AppError(
        400,
        'Cannot delete server with active services',
        'HAS_SERVICES'
      );
    }

    await prisma.server.delete({
      where: { id: req.params.id },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Adopt existing Proxmox
serversRouter.post('/:id/adopt', async (req, res, next) => {
  try {
    const server = await prisma.server.findUnique({
      where: { id: req.params.id },
    });

    if (!server) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    // Create job
    const job = await prisma.job.create({
      data: {
        type: 'ADOPT_SERVER',
        serverId: server.id,
        payload: {},
      },
    });

    // Queue job
    await jobQueue.add('adopt-server', {
      jobId: job.id,
      serverId: server.id,
    });

    // Update server status
    await prisma.server.update({
      where: { id: server.id },
      data: { status: 'CONNECTING' },
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Run hardening playbook
serversRouter.post('/:id/harden', async (req, res, next) => {
  try {
    const server = await prisma.server.findUnique({
      where: { id: req.params.id },
    });

    if (!server) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    if (server.status !== 'CONNECTED' && server.status !== 'READY') {
      throw new AppError(
        400,
        'Server must be connected before hardening',
        'INVALID_STATUS'
      );
    }

    // Create job
    const job = await prisma.job.create({
      data: {
        type: 'HARDEN_SERVER',
        serverId: server.id,
        payload: req.body.options || {},
      },
    });

    // Queue job
    await jobQueue.add('harden-server', {
      jobId: job.id,
      serverId: server.id,
    });

    // Update server status
    await prisma.server.update({
      where: { id: server.id },
      data: { status: 'HARDENING' },
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Get server stats
serversRouter.get('/:id/stats', async (req, res, next) => {
  try {
    const server = await prisma.server.findUnique({
      where: { id: req.params.id },
      select: {
        cpuCores: true,
        memoryMB: true,
        diskGB: true,
        cpuUsage: true,
        memoryUsage: true,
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
