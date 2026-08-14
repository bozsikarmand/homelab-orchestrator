import { backupRepository } from '../repositories/backup.js';
import { backupIntegrityReportRepository } from '../repositories/backupIntegrityReport.js';
import { backupScheduleRepository } from '../repositories/backupSchedule.js';
import { backupTargetRepository } from '../repositories/backupTarget.js';
import { jobRepository } from '../repositories/job.js';
import { organizationRepository } from '../repositories/organization.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requirePlatformAdmin } from '../middleware/auth.js';
import { jobQueue } from '../lib/queue.js';
import { auditRequest } from '../services/audit.js';
import { BackupService } from '../services/backup.js';

export const backupsRouter: Router = Router();

backupsRouter.use(authenticate);
backupsRouter.use(requirePlatformAdmin);

// List backups (with optional filters)
backupsRouter.get('/', async (req, res, next) => {
  try {
    const type = req.query.type as string | undefined;
    const status = req.query.status as string | undefined;
    const orgId = req.query.orgId as string | undefined;
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const offset = Number(req.query.offset) || 0;

    const where: Record<string, unknown> = { orgId: req.user!.orgId };
    if (type) where.type = type;
    if (status) where.status = status;

    const [backups, total] = await Promise.all([
      backupRepository.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        include: {
          target: { select: { name: true, type: true } },
          schedule: { select: { name: true } },
        },
      }),
      backupRepository.count({ where }),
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
    const backup = await backupRepository.findFirst({
      where: { id: req.params.id as string, orgId: req.user!.orgId },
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
    const body = z
      .object({
        type: z.enum([
          'POSTGRES_DUMP',
          'POSTGRES_BASEBACKUP',
          'TF_STATE',
          'OPENBAO_SNAPSHOT',
          'VM_SNAPSHOT',
          'CONFIG_FILES',
          'SERVICE_DATA',
          'ORACLE_EXPDB',
          'APEX_EXPORT',
        ]),
        serviceId: z.string().optional(),
      })
      .parse(req.body);

    const config = body.serviceId ? { serviceId: body.serviceId } : undefined;

    const job = await jobRepository.create({
      data: {
        orgId: req.user!.orgId || (await organizationRepository.findFirst())?.id || '',
        type: 'BACKUP_CREATE',
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add(
      'backup-create',
      {
        jobId: job.id,
        backupType: body.type,
        config,
      },
      { attempts: 1 }
    );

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
    const backup = await backupRepository.findFirst({
      where: { id: req.params.id as string, orgId: req.user!.orgId },
    });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });

    const job = await jobRepository.create({
      data: {
        orgId: backup.orgId || req.user!.orgId || '',
        type: 'BACKUP_RESTORE',
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add(
      'backup-restore',
      {
        jobId: job.id,
        backupId: backup.id,
      },
      { attempts: 1 }
    );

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

// Bulk action on backups
backupsRouter.post('/bulk-action', async (req, res, next) => {
  try {
    const body = z
      .object({
        ids: z.array(z.string().min(1)).min(1),
        action: z.enum(['delete', 'verify', 'drill']),
      })
      .parse(req.body);

    const backups = await backupRepository.findMany({
      where: { id: { in: body.ids }, orgId: req.user!.orgId },
    });
    if (backups.length === 0) return res.status(404).json({ error: 'No matching backups' });

    if (body.action === 'delete') {
      const deletable = backups.filter((b) => !b.lockedUntil || b.lockedUntil <= new Date());
      const locked = backups.filter((b) => b.lockedUntil && b.lockedUntil > new Date());
      if (deletable.length === 0)
        return res
          .status(423)
          .json({ error: 'All selected backups are locked', locked: locked.map((b) => b.id) });
      await backupRepository.deleteMany({
        where: { id: { in: deletable.map((b) => b.id) }, orgId: req.user!.orgId },
      });
      for (const backup of deletable) {
        await auditRequest(req, {
          action: 'BACKUP_DELETED',
          resource: 'backup',
          resourceId: backup.id,
          details: { type: backup.type, bulk: true },
        });
      }
      return res.json({
        success: true,
        deleted: deletable.length,
        skipped: locked.map((b) => b.id),
      });
    }

    if (body.action === 'verify') {
      const service = new BackupService();
      const snapshots = await service.listSnapshots();
      const results = [];
      for (const backup of backups) {
        const meta = backup.metadata as any;
        const snapshotId = meta?.resticSnapshotId;
        const valid = snapshotId
          ? snapshots.some((s: any) => s.short_id === snapshotId || s.id?.startsWith(snapshotId))
          : false;
        await backupRepository.update({
          where: { id: backup.id },
          data: {
            verifiedAt: new Date(),
            metadata: { ...(meta || {}), lastVerification: { valid, at: new Date() } },
          },
        });
        results.push({ id: backup.id, valid, snapshotId });
        await auditRequest(req, {
          action: 'BACKUP_VERIFIED',
          resource: 'backup',
          resourceId: backup.id,
          details: { type: backup.type, bulk: true, valid },
        });
      }
      return res.json({ success: true, results });
    }

    if (body.action === 'drill') {
      const completed = backups.filter((b) => b.status === 'COMPLETED');
      if (completed.length === 0)
        return res.status(400).json({ error: 'Only COMPLETED backups can be drilled' });
      const jobs = [];
      for (const backup of completed) {
        const job = await jobRepository.create({
          data: {
            orgId: req.user!.orgId || (await organizationRepository.findFirst())?.id || '',
            type: 'BACKUP_VERIFY',
            triggeredById: req.user!.userId,
          },
        });
        await jobQueue.add(
          'backup-verify',
          { jobId: job.id, backupId: backup.id },
          { attempts: 1 }
        );
        jobs.push({ backupId: backup.id, jobId: job.id });
        await auditRequest(req, {
          action: 'BACKUP_RESTORED',
          resource: 'backup',
          resourceId: backup.id,
          details: { type: backup.type, drill: true, bulk: true },
        });
      }
      return res.json({ success: true, jobs });
    }

    res.status(400).json({ error: 'Unsupported action' });
  } catch (err) {
    next(err);
  }
});

// Lock / unlock backup (immutability)
backupsRouter.patch('/:id/lock', async (req, res, next) => {
  try {
    const { lockedUntil } = z.object({ lockedUntil: z.string().datetime() }).parse(req.body);
    const existing = await backupRepository.findFirst({
      where: { id: req.params.id as string, orgId: req.user!.orgId },
    });
    if (!existing) return res.status(404).json({ error: 'Backup not found' });
    const backup = await backupRepository.update({
      where: { id: existing.id },
      data: { lockedUntil: new Date(lockedUntil) },
    });
    res.json({ backup });
  } catch (err) {
    next(err);
  }
});

// Backup integrity reports
backupsRouter.get('/integrity-reports', async (req, res, next) => {
  try {
    const orgId = req.query.orgId as string | undefined;
    const reports = await backupIntegrityReportRepository.findMany({
      where: orgId ? { orgId } : {},
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: { target: { select: { name: true } } },
    });
    res.json({ reports });
  } catch (err) {
    next(err);
  }
});

backupsRouter.post('/integrity-reports', async (req, res, next) => {
  try {
    const { orgId, targetId } = z
      .object({ orgId: z.string(), targetId: z.string() })
      .parse(req.body);
    const target = await backupTargetRepository.findUnique({ where: { id: targetId } });
    if (!target) return res.status(404).json({ error: 'Backup target not found' });

    const report = await backupIntegrityReportRepository.create({
      data: { orgId, targetId, status: 'PENDING' },
    });

    const job = await jobRepository.create({
      data: {
        orgId,
        type: 'BACKUP_INTEGRITY_REPORT',
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add(
      'backup-integrity-report',
      {
        jobId: job.id,
        reportId: report.id,
        targetId,
      },
      { attempts: 1 }
    );

    res.status(201).json({ report, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

backupsRouter.patch('/:id/unlock', async (req, res, next) => {
  try {
    const existing = await backupRepository.findFirst({
      where: { id: req.params.id as string, orgId: req.user!.orgId },
    });
    if (!existing) return res.status(404).json({ error: 'Backup not found' });
    const backup = await backupRepository.update({
      where: { id: existing.id },
      data: { lockedUntil: null },
    });
    res.json({ backup });
  } catch (err) {
    next(err);
  }
});

// Delete a backup
backupsRouter.delete('/:id', async (req, res, next) => {
  try {
    const backup = await backupRepository.findFirst({
      where: { id: req.params.id as string, orgId: req.user!.orgId },
      include: { target: true },
    });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });
    if (backup.lockedUntil && backup.lockedUntil > new Date()) {
      return res
        .status(423)
        .json({ error: 'Backup is locked until ' + backup.lockedUntil.toISOString() });
    }

    // Restic handles storage — backup record deletion is sufficient
    // The restic forget/prune in cleanup will handle orphaned data

    await backupRepository.delete({ where: { id: backup.id } });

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

// Rotate backup encryption key (restic password)
backupsRouter.post('/key-rotation', async (req, res, next) => {
  try {
    const body = z.object({ newPassword: z.string().min(8) }).parse(req.body);

    const job = await jobRepository.create({
      data: {
        orgId: req.user!.orgId || (await organizationRepository.findFirst())?.id || '',
        type: 'BACKUP_KEY_ROTATION',
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add(
      'backup-key-rotation',
      {
        jobId: job.id,
        newPassword: body.newPassword,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'BACKUP_SCHEDULE_UPDATED',
      resource: 'backup',
      details: { keyRotation: true },
    });

    res.json({ success: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// Verify backup checksum integrity
backupsRouter.post('/:id/verify', async (req, res, next) => {
  try {
    const backup = await backupRepository.findFirst({
      where: { id: req.params.id as string, orgId: req.user!.orgId },
      include: { target: true },
    });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });

    // With Restic, verify by checking snapshot existence
    const meta = backup.metadata as any;
    const snapshotId = meta?.resticSnapshotId;
    if (!snapshotId) {
      return res.status(400).json({ error: 'No restic snapshot ID' });
    }

    try {
      const service = new BackupService();
      const snapshots = await service.listSnapshots();
      const valid = snapshots.some(
        (s: any) => s.short_id === snapshotId || s.id?.startsWith(snapshotId)
      );

      await backupRepository.update({
        where: { id: backup.id },
        data: {
          verifiedAt: new Date(),
          metadata: { ...(meta || {}), lastVerification: { valid, at: new Date() } },
        },
      });

      res.json({ valid, snapshotId });
    } finally {
      // No temp files with restic verify
    }
  } catch (err) {
    next(err);
  }
});

// Trigger a full restore drill (backup-verify job)
backupsRouter.post('/:id/drill', async (req, res, next) => {
  try {
    const backup = await backupRepository.findFirst({
      where: { id: req.params.id as string, orgId: req.user!.orgId },
    });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });
    if (backup.status !== 'COMPLETED')
      return res.status(400).json({ error: 'Only COMPLETED backups can be drilled' });

    const job = await jobRepository.create({
      data: {
        orgId: backup.orgId || req.user!.orgId || '',
        type: 'BACKUP_VERIFY',
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add(
      'backup-verify',
      {
        jobId: job.id,
        backupId: backup.id,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'BACKUP_RESTORED',
      resource: 'backup',
      resourceId: backup.id,
      details: { type: backup.type, drill: true },
    });

    res.json({ success: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// --- Backup targets ---

backupsRouter.get('/targets', async (req, res, next) => {
  try {
    const orgId = req.query.orgId as string | undefined;
    const targets = await backupTargetRepository.findMany({
      where: orgId ? { orgId } : {},
      orderBy: { name: 'asc' },
      include: { replicationTarget: { select: { id: true, name: true } } },
    });
    res.json({ targets });
  } catch (err) {
    next(err);
  }
});

// Update replication target for a backup target
backupsRouter.patch('/targets/:id/replication', async (req, res, next) => {
  try {
    const target = await backupTargetRepository.update({
      where: { id: req.params.id as string },
      data: { replicationTargetId: req.body.replicationTargetId || null },
      include: { replicationTarget: { select: { id: true, name: true } } },
    });
    res.json({ target });
  } catch (err) {
    next(err);
  }
});

// Trigger manual replication to secondary target
backupsRouter.post('/targets/:id/replicate', async (req, res, next) => {
  try {
    const target = await backupTargetRepository.findUnique({
      where: { id: req.params.id as string },
      include: { replicationTarget: true },
    });
    if (!target) return res.status(404).json({ error: 'Backup target not found' });
    if (!target.replicationTarget)
      return res.status(400).json({ error: 'No replication target configured' });

    const job = await jobRepository.create({
      data: {
        orgId: req.user!.orgId || (await organizationRepository.findFirst())?.id || '',
        type: 'BACKUP_REPLICATION',
        triggeredById: req.user!.userId,
      },
    });

    await jobQueue.add(
      'backup-replication',
      {
        jobId: job.id,
        sourceTargetId: target.id,
        destinationTargetId: target.replicationTarget.id,
      },
      { attempts: 1 }
    );

    await auditRequest(req, {
      action: 'BACKUP_CREATED',
      resource: 'backup',
      details: { replication: true, source: target.id, destination: target.replicationTarget.id },
    });

    res.json({ success: true, jobId: job.id });
  } catch (err) {
    next(err);
  }
});

// --- Schedules ---

// List schedules
backupsRouter.get('/schedules/list', async (req, res, next) => {
  try {
    const orgId = req.query.orgId as string | undefined;
    const schedules = await backupScheduleRepository.findMany({
      where: orgId ? { target: { orgId } } : {},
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
    const body = z
      .object({
        cronExpression: z.string().optional(),
        retentionDays: z.number().int().min(1).max(365).optional(),
        enabled: z.boolean().optional(),
      })
      .parse(req.body);

    const schedule = await backupScheduleRepository.update({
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
          attempts: 1,
        }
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

// Create schedule
backupsRouter.post('/schedules', async (req, res, next) => {
  try {
    const body = z
      .object({
        name: z.string().min(1).max(100),
        type: z.enum([
          'POSTGRES_DUMP',
          'TF_STATE',
          'OPENBAO_SNAPSHOT',
          'VM_SNAPSHOT',
          'SERVICE_DATA',
        ]),
        cronExpression: z.string().min(1),
        retentionDays: z.number().int().min(1).max(365),
        targetId: z.string().optional(),
        enabled: z.boolean().default(true),
      })
      .parse(req.body);

    const schedule = await backupScheduleRepository.create({
      data: {
        name: body.name,
        type: body.type,
        cronExpression: body.cronExpression,
        retentionDays: body.retentionDays,
        targetId: body.targetId,
        enabled: body.enabled,
      },
    });

    if (schedule.enabled) {
      await jobQueue.add(
        'backup-create',
        { jobId: `sched-${schedule.id}`, backupType: schedule.type, scheduleId: schedule.id },
        {
          repeat: { pattern: schedule.cronExpression },
          jobId: `backup-schedule-${schedule.id}`,
          attempts: 1,
        }
      );
    }

    await auditRequest(req, {
      action: 'BACKUP_SCHEDULE_UPDATED',
      resource: 'backup_schedule',
      resourceId: schedule.id,
      details: { created: true },
    });

    res.json({ success: true, schedule });
  } catch (err) {
    next(err);
  }
});

// Delete schedule
backupsRouter.delete('/schedules/:id', async (req, res, next) => {
  try {
    const id = req.params.id as string;
    const schedule = await backupScheduleRepository.findUnique({ where: { id } });
    if (!schedule) return res.status(404).json({ error: 'Schedule not found' });

    const repeatableJobs = await jobQueue.getRepeatableJobs();
    for (const rj of repeatableJobs) {
      if (rj.id === `backup-schedule-${schedule.id}`) {
        await jobQueue.removeRepeatableByKey(rj.key);
      }
    }

    await backupScheduleRepository.delete({ where: { id } });

    await auditRequest(req, {
      action: 'BACKUP_SCHEDULE_UPDATED',
      resource: 'backup_schedule',
      resourceId: schedule.id,
      details: { deleted: true },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});
