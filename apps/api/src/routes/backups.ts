import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requirePlatformAdmin } from '../middleware/auth.js';
import { prisma } from '../lib/prisma.js';
import { jobQueue } from '../lib/queue.js';
import { auditRequest } from '../services/audit.js';
import { computeChecksum } from '../services/backup-crypto.js';
import { createStorageFromTarget } from '../services/backup-storage.js';

export const backupsRouter: Router = Router();

backupsRouter.use(authenticate);
backupsRouter.use(requirePlatformAdmin);

// List backups (with optional filters)
backupsRouter.get('/', async (req, res, next) => {
  try {
    const type = req.query.type as string | undefined;
    const status = req.query.status as string | undefined;
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const offset = Number(req.query.offset) || 0;

    const where: Record<string, unknown> = {};
    if (type) where.type = type;
    if (status) where.status = status;

    const [backups, total] = await Promise.all([
      prisma.backup.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        include: { target: { select: { name: true, type: true } }, schedule: { select: { name: true } } },
      }),
      prisma.backup.count({ where }),
    ]);

    // Serialize BigInt
    const serialized = backups.map((b) => ({
      ...b,
      sizeBytes: b.sizeBytes?.toString() ?? null,
    }));

    res.json({ backups: serialized, total });
  } catch (err) {
    next(err);
  }
});

// Get single backup
backupsRouter.get('/:id', async (req, res, next) => {
  try {
    const backup = await prisma.backup.findUnique({
      where: { id: req.params.id as string },
      include: { target: true, schedule: true },
    });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });
    res.json({ backup: { ...backup, sizeBytes: backup.sizeBytes?.toString() ?? null } });
  } catch (err) {
    next(err);
  }
});

// Trigger manual backup
backupsRouter.post('/', async (req, res, next) => {
  try {
    const body = z.object({
      type: z.enum(['POSTGRES_DUMP', 'TF_STATE', 'OPENBAO_SNAPSHOT', 'VM_SNAPSHOT']),
    }).parse(req.body);

    const job = await prisma.job.create({
      data: {
        orgId: req.user!.orgId || (await prisma.organization.findFirst())?.id || '',
        type: 'BACKUP_CREATE',
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('backup-create', {
      jobId: job.id,
      backupType: body.type,
    });

    await auditRequest(req, {
      action: 'BACKUP_CREATED',
      resource: 'backup',
      details: { type: body.type, manual: true },
    });

    res.json({ success: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// Trigger restore
backupsRouter.post('/:id/restore', async (req, res, next) => {
  try {
    const backup = await prisma.backup.findUnique({ where: { id: req.params.id as string } });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });

    const job = await prisma.job.create({
      data: {
        orgId: req.user!.orgId || (await prisma.organization.findFirst())?.id || '',
        type: 'BACKUP_RESTORE',
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add('backup-restore', {
      jobId: job.id,
      backupId: backup.id,
    });

    await auditRequest(req, {
      action: 'BACKUP_RESTORED',
      resource: 'backup',
      resourceId: backup.id,
      details: { type: backup.type },
    });

    res.json({ success: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// Delete a backup
backupsRouter.delete('/:id', async (req, res, next) => {
  try {
    const backup = await prisma.backup.findUnique({
      where: { id: req.params.id as string },
      include: { target: true },
    });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });

    // Delete file from storage
    if (backup.target && backup.storagePath) {
      const storage = createStorageFromTarget(backup.target);
      await storage.delete(backup.storagePath);
    }

    await prisma.backup.delete({ where: { id: backup.id } });

    await auditRequest(req, {
      action: 'BACKUP_DELETED',
      resource: 'backup',
      resourceId: backup.id,
      details: { type: backup.type },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Verify backup checksum integrity
backupsRouter.post('/:id/verify', async (req, res, next) => {
  try {
    const backup = await prisma.backup.findUnique({
      where: { id: req.params.id as string },
      include: { target: true },
    });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });
    if (!backup.target || !backup.storagePath || !backup.checksum) {
      return res.status(400).json({ error: 'Backup has no verifiable data' });
    }

    const storage = createStorageFromTarget(backup.target);
    const tmpPath = `/tmp/verify-${backup.id}`;

    try {
      await storage.read(backup.storagePath, tmpPath);
      const currentChecksum = await computeChecksum(tmpPath);
      const valid = currentChecksum === backup.checksum;

      await prisma.backup.update({
        where: { id: backup.id },
        data: { verifiedAt: new Date(), metadata: { ...(backup.metadata as any || {}), lastVerification: { valid, at: new Date() } } },
      });

      res.json({ valid, expectedChecksum: backup.checksum, actualChecksum: currentChecksum });
    } finally {
      const fs = await import('fs/promises');
      await fs.unlink(tmpPath).catch(() => {});
    }
  } catch (err) {
    next(err);
  }
});

// --- Schedules ---

// List schedules
backupsRouter.get('/schedules/list', async (_req, res, next) => {
  try {
    const schedules = await prisma.backupSchedule.findMany({
      orderBy: { name: 'asc' },
      include: { target: { select: { name: true, type: true } } },
    });
    res.json({ schedules });
  } catch (err) {
    next(err);
  }
});

// Update schedule
backupsRouter.put('/schedules/:id', async (req, res, next) => {
  try {
    const body = z.object({
      cronExpression: z.string().optional(),
      retentionDays: z.number().int().min(1).max(365).optional(),
      enabled: z.boolean().optional(),
    }).parse(req.body);

    const schedule = await prisma.backupSchedule.update({
      where: { id: req.params.id as string },
      data: body,
    });

    // Re-register or remove BullMQ repeatable job
    const repeatJobId = `backup-schedule-${schedule.id}`;

    // Remove existing repeatable
    const repeatableJobs = await jobQueue.getRepeatableJobs();
    for (const rj of repeatableJobs) {
      if (rj.id === repeatJobId) {
        await jobQueue.removeRepeatableByKey(rj.key);
      }
    }

    // Re-add if enabled
    if (schedule.enabled) {
      await jobQueue.add(
        'backup-create',
        { jobId: `sched-${schedule.id}`, backupType: schedule.type, scheduleId: schedule.id },
        {
          repeat: { pattern: schedule.cronExpression },
          jobId: repeatJobId,
        },
      );
    }

    await auditRequest(req, {
      action: 'BACKUP_SCHEDULE_UPDATED',
      resource: 'backup_schedule',
      resourceId: schedule.id,
      details: body,
    });

    res.json({ success: true, schedule });
  } catch (err) {
    next(err);
  }
});
