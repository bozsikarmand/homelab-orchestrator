import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { jobQueue } from '../lib/queue.js';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/error.js';

export const servicesRouter = Router();

servicesRouter.use(authenticate);

const deployServiceSchema = z.object({
  serverId: z.string().cuid(),
  catalogSlug: z.string().min(1),
  name: z.string().min(1).max(100),
  config: z.record(z.any()).default({}),
});

// List all services
servicesRouter.get('/', async (req, res, next) => {
  try {
    const { serverId } = req.query;

    const services = await prisma.service.findMany({
      where: serverId ? { serverId: serverId as string } : undefined,
      include: {
        server: {
          select: { id: true, name: true, ipAddress: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ services });
  } catch (err) {
    next(err);
  }
});

// Get single service
servicesRouter.get('/:id', async (req, res, next) => {
  try {
    const service = await prisma.service.findUnique({
      where: { id: req.params.id },
      include: {
        server: true,
        jobs: {
          take: 10,
          orderBy: { createdAt: 'desc' },
        },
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
    const { serverId, catalogSlug, name, config } = deployServiceSchema.parse(
      req.body
    );

    // Verify server exists and is ready
    const server = await prisma.server.findUnique({
      where: { id: serverId },
    });

    if (!server) {
      throw new AppError(404, 'Server not found', 'NOT_FOUND');
    }

    if (server.status !== 'READY' && server.status !== 'CONNECTED') {
      throw new AppError(
        400,
        'Server not ready for deployments',
        'SERVER_NOT_READY'
      );
    }

    // Create service
    const service = await prisma.service.create({
      data: {
        serverId,
        catalogSlug,
        name,
        config,
        status: 'PENDING',
      },
    });

    // Create deploy job
    const job = await prisma.job.create({
      data: {
        type: 'DEPLOY_SERVICE',
        serviceId: service.id,
        serverId,
        payload: { config },
      },
    });

    // Queue job
    await jobQueue.add('deploy-service', {
      jobId: job.id,
      serviceId: service.id,
      serverId,
      catalogSlug,
      config,
    });

    // Update service status
    await prisma.service.update({
      where: { id: service.id },
      data: { status: 'DEPLOYING' },
    });

    res.status(201).json({ service, job });
  } catch (err) {
    next(err);
  }
});

// Destroy service
servicesRouter.delete('/:id', async (req, res, next) => {
  try {
    const service = await prisma.service.findUnique({
      where: { id: req.params.id },
    });

    if (!service) {
      throw new AppError(404, 'Service not found', 'NOT_FOUND');
    }

    // Create destroy job
    const job = await prisma.job.create({
      data: {
        type: 'DESTROY_SERVICE',
        serviceId: service.id,
        serverId: service.serverId,
        payload: {},
      },
    });

    // Queue job
    await jobQueue.add('destroy-service', {
      jobId: job.id,
      serviceId: service.id,
    });

    // Update service status
    await prisma.service.update({
      where: { id: service.id },
      data: { status: 'DESTROYING' },
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Start service
servicesRouter.post('/:id/start', async (req, res, next) => {
  try {
    const service = await prisma.service.findUnique({
      where: { id: req.params.id },
    });

    if (!service) {
      throw new AppError(404, 'Service not found', 'NOT_FOUND');
    }

    if (service.status !== 'STOPPED') {
      throw new AppError(400, 'Service is not stopped', 'INVALID_STATUS');
    }

    const job = await prisma.job.create({
      data: {
        type: 'START_SERVICE',
        serviceId: service.id,
        serverId: service.serverId,
      },
    });

    await jobQueue.add('start-service', {
      jobId: job.id,
      serviceId: service.id,
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Stop service
servicesRouter.post('/:id/stop', async (req, res, next) => {
  try {
    const service = await prisma.service.findUnique({
      where: { id: req.params.id },
    });

    if (!service) {
      throw new AppError(404, 'Service not found', 'NOT_FOUND');
    }

    if (service.status !== 'RUNNING') {
      throw new AppError(400, 'Service is not running', 'INVALID_STATUS');
    }

    const job = await prisma.job.create({
      data: {
        type: 'STOP_SERVICE',
        serviceId: service.id,
        serverId: service.serverId,
      },
    });

    await jobQueue.add('stop-service', {
      jobId: job.id,
      serviceId: service.id,
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// Restart service
servicesRouter.post('/:id/restart', async (req, res, next) => {
  try {
    const service = await prisma.service.findUnique({
      where: { id: req.params.id },
    });

    if (!service) {
      throw new AppError(404, 'Service not found', 'NOT_FOUND');
    }

    const job = await prisma.job.create({
      data: {
        type: 'RESTART_SERVICE',
        serviceId: service.id,
        serverId: service.serverId,
      },
    });

    await jobQueue.add('restart-service', {
      jobId: job.id,
      serviceId: service.id,
    });

    res.json({ job });
  } catch (err) {
    next(err);
  }
});
