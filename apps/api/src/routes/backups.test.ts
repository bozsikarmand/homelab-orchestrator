import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', orgId: 'org-1', orgRole: 'ADMIN', isPlatformAdmin: true };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

const queueMock = vi.hoisted(() => ({
  add: vi.fn().mockResolvedValue(undefined),
  getRepeatableJobs: vi.fn().mockResolvedValue([]),
  removeRepeatableByKey: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/queue.js', () => ({
  jobQueue: queueMock,
}));

vi.mock('../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

const listSnapshotsMock = vi.hoisted(() => vi.fn());

vi.mock('../services/backup.js', () => ({
  BackupService: class {
    listSnapshots = listSnapshotsMock;
  },
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/backup.js', () => ({
  backupRepository: repoMockH(['findMany', 'count', 'findFirst', 'update', 'delete', 'deleteMany']),
}));
vi.mock('../repositories/backupIntegrityReport.js', () => ({
  backupIntegrityReportRepository: repoMockH(['findMany', 'create']),
}));
vi.mock('../repositories/backupSchedule.js', () => ({
  backupScheduleRepository: repoMockH(['findMany', 'create', 'update', 'delete', 'findUnique']),
}));
vi.mock('../repositories/backupTarget.js', () => ({
  backupTargetRepository: repoMockH(['findMany', 'update', 'findUnique']),
}));
vi.mock('../repositories/job.js', () => ({ jobRepository: repoMockH(['create']) }));
vi.mock('../repositories/organization.js', () => ({
  organizationRepository: repoMockH(['findFirst']),
}));

import { backupRepository } from '../repositories/backup.js';
import { backupScheduleRepository } from '../repositories/backupSchedule.js';
import { backupTargetRepository } from '../repositories/backupTarget.js';
import { jobRepository } from '../repositories/job.js';
import { jobQueue } from '../lib/queue.js';
import { errorHandler } from '../middleware/error.js';
import { backupsRouter } from './backups.js';

const backups = backupRepository as any;
const schedules = backupScheduleRepository as any;
const targets = backupTargetRepository as any;
const jobs = jobRepository as any;
const queue = jobQueue as any;

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  queue.getRepeatableJobs.mockResolvedValue([]);
  app = express();
  app.use(express.json());
  app.use('/backups', backupsRouter);
  app.use(errorHandler as any);
  jobs.create.mockResolvedValue({ id: 'job-1' });
});

describe('backups routes', () => {
  it('GET / lists org-scoped backups with BigInt sizes serialized', async () => {
    backups.findMany.mockResolvedValue([
      {
        id: 'b1',
        type: 'POSTGRES_DUMP',
        status: 'COMPLETED',
        sizeBytes: BigInt(12345),
        target: { name: 'local', type: 'LOCAL' },
        schedule: { name: 'nightly' },
      },
    ]);
    backups.count.mockResolvedValue(1);

    const res = await request(app).get('/backups?type=POSTGRES_DUMP&status=COMPLETED');

    expect(res.status).toBe(200);
    expect(backups.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: 'org-1', type: 'POSTGRES_DUMP', status: 'COMPLETED' },
      })
    );
    expect(res.body.backups[0].sizeBytes).toBe('12345');
  });

  it('GET /:id 404s for other orgs and serializes the size', async () => {
    backups.findFirst.mockResolvedValueOnce(null);
    expect((await request(app).get('/backups/b1')).status).toBe(404);

    backups.findFirst.mockResolvedValue({ id: 'b1', sizeBytes: BigInt(7) });
    const res = await request(app).get('/backups/b1');
    expect(res.body.backup.sizeBytes).toBe('7');
  });

  it('POST / triggers a manual backup job', async () => {
    const res = await request(app).post('/backups').send({ type: 'TF_STATE' });
    expect(res.status).toBe(200);
    expect(queue.add).toHaveBeenCalledWith(
      'backup-create',
      { jobId: 'job-1', backupType: 'TF_STATE', config: undefined },
      { attempts: 1 }
    );
  });

  it('POST /:id/restore queues the restore', async () => {
    backups.findFirst.mockResolvedValueOnce(null);
    expect((await request(app).post('/backups/b1/restore').send({})).status).toBe(404);

    backups.findFirst.mockResolvedValue({ id: 'b1', orgId: 'org-1', type: 'POSTGRES_DUMP' });
    const res = await request(app).post('/backups/b1/restore').send({});
    expect(res.status).toBe(200);
    expect(queue.add).toHaveBeenCalledWith(
      'backup-restore',
      { jobId: 'job-1', backupId: 'b1' },
      { attempts: 1 }
    );
  });

  it('bulk delete returns 423 when everything is locked', async () => {
    backups.findMany.mockResolvedValue([
      { id: 'b1', lockedUntil: new Date(Date.now() + 86400000) },
    ]);
    const res = await request(app)
      .post('/backups/bulk-action')
      .send({ ids: ['b1'], action: 'delete' });
    expect(res.status).toBe(423);
    expect(backups.deleteMany).not.toHaveBeenCalled();
  });

  it('bulk delete removes unlocked backups and reports skipped ones', async () => {
    backups.findMany.mockResolvedValue([
      { id: 'b1', type: 'TF_STATE', lockedUntil: null },
      { id: 'b2', type: 'TF_STATE', lockedUntil: new Date(Date.now() + 86400000) },
    ]);
    backups.deleteMany.mockResolvedValue({ count: 1 });

    const res = await request(app)
      .post('/backups/bulk-action')
      .send({ ids: ['b1', 'b2'], action: 'delete' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, deleted: 1, skipped: ['b2'] });
    expect(backups.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['b1'] }, orgId: 'org-1' },
    });
  });

  it('bulk verify matches restic snapshots by short id', async () => {
    backups.findMany.mockResolvedValue([
      { id: 'b1', type: 'POSTGRES_DUMP', metadata: { resticSnapshotId: 'abc12345' } },
      { id: 'b2', type: 'TF_STATE', metadata: {} },
    ]);
    backups.update.mockResolvedValue({});
    listSnapshotsMock.mockResolvedValue([{ short_id: 'abc12345' }]);

    const res = await request(app)
      .post('/backups/bulk-action')
      .send({ ids: ['b1', 'b2'], action: 'verify' });

    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([
      { id: 'b1', valid: true, snapshotId: 'abc12345' },
      { id: 'b2', valid: false, snapshotId: undefined },
    ]);
    expect(backups.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'b1' },
        data: expect.objectContaining({
          verifiedAt: expect.any(Date),
          metadata: expect.objectContaining({
            lastVerification: expect.objectContaining({ valid: true }),
          }),
        }),
      })
    );
  });

  it('bulk drill queues verify jobs for completed backups only', async () => {
    backups.findMany.mockResolvedValueOnce([{ id: 'b1', status: 'FAILED' }]);
    expect(
      (
        await request(app)
          .post('/backups/bulk-action')
          .send({ ids: ['b1'], action: 'drill' })
      ).status
    ).toBe(400);

    backups.findMany.mockResolvedValueOnce([{ id: 'b1', status: 'COMPLETED', type: 'TF_STATE' }]);
    const res = await request(app)
      .post('/backups/bulk-action')
      .send({ ids: ['b1'], action: 'drill' });
    expect(res.status).toBe(200);
    expect(queue.add).toHaveBeenCalledWith(
      'backup-verify',
      { jobId: 'job-1', backupId: 'b1' },
      { attempts: 1 }
    );
  });

  it('lock and unlock manage the immutability window', async () => {
    backups.findFirst.mockResolvedValueOnce(null);
    expect(
      (await request(app).patch('/backups/b1/lock').send({ lockedUntil: '2030-01-01T00:00:00Z' }))
        .status
    ).toBe(404);

    backups.findFirst.mockResolvedValue({ id: 'b1' });
    backups.update.mockResolvedValue({ id: 'b1', lockedUntil: new Date('2030-01-01') });
    const res = await request(app)
      .patch('/backups/b1/lock')
      .send({ lockedUntil: '2030-01-01T00:00:00Z' });
    expect(res.status).toBe(200);
    expect(backups.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'b1' },
        data: { lockedUntil: new Date('2030-01-01T00:00:00Z') },
      })
    );

    const unlock = await request(app).patch('/backups/b1/unlock').send({});
    expect(unlock.status).toBe(200);
    expect(backups.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { lockedUntil: null } })
    );
  });

  it('key rotation requires a strong password', async () => {
    expect(
      (await request(app).post('/backups/key-rotation').send({ newPassword: 'short' })).status
    ).toBe(400);

    const res = await request(app)
      .post('/backups/key-rotation')
      .send({ newPassword: 'long-enough-password' });
    expect(res.status).toBe(200);
    expect(queue.add).toHaveBeenCalledWith(
      'backup-key-rotation',
      expect.objectContaining({ jobId: 'job-1' }),
      { attempts: 1 }
    );
  });

  it('single-backup verify and drill', async () => {
    backups.findFirst.mockResolvedValue({ id: 'b1', metadata: {} });
    expect((await request(app).post('/backups/b1/verify').send({})).status).toBe(400);

    backups.findFirst.mockResolvedValue({
      id: 'b1',
      status: 'COMPLETED',
      metadata: { resticSnapshotId: 'deadbeef' },
    });
    listSnapshotsMock.mockResolvedValue([{ id: 'deadbeef00' }]);
    const verify = await request(app).post('/backups/b1/verify').send({});
    expect(verify.body.valid).toBe(true);

    backups.findFirst.mockResolvedValue({ id: 'b1', status: 'COMPLETED', type: 'TF_STATE' });
    const drill = await request(app).post('/backups/b1/drill').send({});
    expect(drill.status).toBe(200);
    expect(queue.add).toHaveBeenCalledWith(
      'backup-verify',
      { jobId: 'job-1', backupId: 'b1' },
      { attempts: 1 }
    );
  });

  it('targets stay org-scoped and replication is configurable', async () => {
    targets.findMany.mockResolvedValue([{ id: 't1', name: 'local' }]);
    const res = await request(app).get('/backups/targets');
    expect(res.status).toBe(200);
    expect(targets.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: 'org-1' } })
    );

    targets.update.mockResolvedValue({ id: 't1', replicationTargetId: null });
    const cleared = await request(app).patch('/backups/targets/t1/replication').send({});
    expect(cleared.status).toBe(200);
    expect(targets.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { replicationTargetId: null } })
    );
  });

  it('manual replication requires a configured destination', async () => {
    targets.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).post('/backups/targets/t1/replicate').send({})).status).toBe(404);

    targets.findUnique.mockResolvedValue({ id: 't1', replicationTarget: null });
    expect((await request(app).post('/backups/targets/t1/replicate').send({})).status).toBe(400);

    targets.findUnique.mockResolvedValue({
      id: 't1',
      replicationTarget: { id: 't2', name: 'offsite' },
    });
    const res = await request(app).post('/backups/targets/t1/replicate').send({});
    expect(res.status).toBe(200);
    expect(queue.add).toHaveBeenCalledWith(
      'backup-replication',
      { jobId: 'job-1', sourceTargetId: 't1', destinationTargetId: 't2' },
      { attempts: 1 }
    );
  });

  it('schedule create registers a repeatable job', async () => {
    schedules.create.mockResolvedValue({
      id: 'sch-1',
      enabled: true,
      type: 'POSTGRES_DUMP',
      cronExpression: '0 3 * * *',
    });

    const res = await request(app).post('/backups/schedules').send({
      name: 'nightly',
      type: 'POSTGRES_DUMP',
      cronExpression: '0 3 * * *',
      retentionDays: 30,
    });

    expect(res.status).toBe(200);
    expect(queue.add).toHaveBeenCalledWith(
      'backup-create',
      { jobId: 'sched-sch-1', backupType: 'POSTGRES_DUMP', scheduleId: 'sch-1' },
      expect.objectContaining({
        repeat: { pattern: '0 3 * * *' },
        jobId: 'backup-schedule-sch-1',
      })
    );
  });

  it('schedule update replaces the repeatable registration', async () => {
    schedules.update.mockResolvedValue({
      id: 'sch-1',
      enabled: true,
      type: 'TF_STATE',
      cronExpression: '0 6 * * 1',
    });
    queue.getRepeatableJobs.mockResolvedValue([{ id: 'backup-schedule-sch-1', key: 'old-key' }]);

    const res = await request(app)
      .put('/backups/schedules/sch-1')
      .send({ cronExpression: '0 6 * * 1', enabled: true });

    expect(res.status).toBe(200);
    expect(queue.removeRepeatableByKey).toHaveBeenCalledWith('old-key');
    expect(queue.add).toHaveBeenCalledWith(
      'backup-create',
      expect.objectContaining({ scheduleId: 'sch-1' }),
      expect.objectContaining({ repeat: { pattern: '0 6 * * 1' } })
    );
  });

  it('schedule delete removes the repeatable job first', async () => {
    schedules.findUnique.mockResolvedValueOnce(null);
    expect((await request(app).delete('/backups/schedules/missing')).status).toBe(404);

    schedules.findUnique.mockResolvedValue({ id: 'sch-1' });
    queue.getRepeatableJobs.mockResolvedValue([{ id: 'backup-schedule-sch-1', key: 'k1' }]);
    const res = await request(app).delete('/backups/schedules/sch-1');
    expect(res.status).toBe(200);
    expect(queue.removeRepeatableByKey).toHaveBeenCalledWith('k1');
    expect(schedules.delete).toHaveBeenCalledWith({ where: { id: 'sch-1' } });
  });
});
