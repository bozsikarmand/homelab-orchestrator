import { backupRepository } from '../repositories/backup.js';
import { backupScheduleRepository } from '../repositories/backupSchedule.js';
import { jobRepository } from '../repositories/job.js';
import { organizationRepository } from '../repositories/organization.js';
import { serviceRepository } from '../repositories/service.js';
import { serviceTaskRepository } from '../repositories/serviceTask.js';
import { logger } from '../lib/logger.js';
import { Worker, Job } from 'bullmq';
import { redis } from '../lib/redis.js';
import { emitJobStatus } from '../routes/events.js';
import { jobContext } from '../middleware/requestLogger.js';
import { sendJobStatusEmail, initializeEmail } from '../services/email.js';
import { audit } from '../services/audit.js';
import { dispatchWebhook } from '../services/webhook-dispatcher.js';
import { registerJobSignal, abortJobSignal, unregisterJobSignal } from './signals.js';

// Import job handlers
import { handleAdoptServer } from './handlers/adopt-server.js';
import { handleHardenServer } from './handlers/harden-server.js';
import { handleServerDiskCleanup } from './handlers/server-disk-cleanup.js';
import { handleServerSshKeyRotation } from './handlers/server-ssh-key-rotation.js';
import { handleVmSnapshot } from './handlers/vm-snapshot.js';
import { handleLdapSync } from './handlers/ldap-sync.js';
import { handleDeployService } from './handlers/deploy-service.js';
import { handleDestroyService } from './handlers/destroy-service.js';
import { handleStartService } from './handlers/start-service.js';
import { handleStopService } from './handlers/stop-service.js';
import { handleRestartService } from './handlers/restart-service.js';
import { handleRotateCredentials } from './handlers/rotate-credentials.js';
import { handleRotateAllSecrets } from './handlers/rotate-all-secrets.js';
import { handleBackupCreate } from './handlers/backup-create.js';
import { handleBackupRestore } from './handlers/backup-restore.js';
import { handleBackupCleanup } from './handlers/backup-cleanup.js';
import { handleBackupVerify } from './handlers/backup-verify.js';
import { handleBackupRestoreDrill } from './handlers/backup-restore-drill.js';
import { handleBackupKeyRotation } from './handlers/backup-key-rotation.js';
import { handleBackupReplication } from './handlers/backup-replication.js';
import { handleBackupIntegrityReport } from './handlers/backup-integrity-report.js';
import { handleWebhookDispatch } from './handlers/webhook-dispatch.js';
import { handleHealthCheck } from './handlers/health-check.js';
import { handleAcmeRenewal } from './handlers/acme-renewal.js';
import { handleDbMigration } from './handlers/db-migration.js';
import { handleRefreshGeoIP } from './handlers/refresh-geoip.js';
import { handleApexGitSync } from './handlers/apex-git-sync.js';
import { handleApexUpdate } from './handlers/apex-update.js';
import { handleApexWorkspace } from './handlers/apex-workspace.js';
import { handleApexLogsCollect } from './handlers/apex-logs-collect.js';
import { handleApexBackupDrill } from './handlers/apex-backup-drill.js';
import { handleServiceTask } from './handlers/service-task.js';
import { handleSecurityScan } from './handlers/security-scan.js';
import { handleCtLogCheck } from './handlers/ct-log-check.js';
import { handleVulnerabilityScan } from './handlers/vulnerability-scan.js';
import { handleConfigDriftScan } from './handlers/config-drift-scan.js';
import { handleAppRollback } from './handlers/app-rollback.js';
import { handleAppPreview } from './handlers/app-preview.js';
import { handleAnonymizeAuditLogs } from './handlers/anonymize-audit-logs.js';
import { handleOrgDataExport } from './handlers/org-data-export.js';
import { handleExportCleanup } from './handlers/export-cleanup.js';
import { handleSupportSlaMonitor } from './handlers/support-sla-monitor.js';

type JobHandler = (job: Job) => Promise<void>;

const handlers: Record<string, JobHandler> = {
  'adopt-server': handleAdoptServer,
  'harden-server': handleHardenServer,
  'server-disk-cleanup': handleServerDiskCleanup,
  'server-ssh-key-rotation': handleServerSshKeyRotation,
  'vm-snapshot': handleVmSnapshot,
  'ldap-sync': handleLdapSync,
  'deploy-service': handleDeployService,
  'destroy-service': handleDestroyService,
  'start-service': handleStartService,
  'stop-service': handleStopService,
  'restart-service': handleRestartService,
  'rotate-credentials': handleRotateCredentials,
  'rotate-all-secrets': handleRotateAllSecrets,
  'backup-create': handleBackupCreate,
  'backup-restore': handleBackupRestore,
  'backup-cleanup': handleBackupCleanup,
  'backup-verify': handleBackupVerify,
  'backup-restore-drill': handleBackupRestoreDrill,
  'backup-key-rotation': handleBackupKeyRotation,
  'backup-replication': handleBackupReplication,
  'backup-integrity-report': handleBackupIntegrityReport,
  'webhook-dispatch': handleWebhookDispatch,
  'health-check': handleHealthCheck,
  'refresh-geoip': handleRefreshGeoIP,
  'apex-git-sync': handleApexGitSync,
  'apex-update': handleApexUpdate,
  'apex-workspace': handleApexWorkspace,
  'apex-logs-collect': handleApexLogsCollect,
  'apex-backup-drill': handleApexBackupDrill,
  'service-task': handleServiceTask,
  'security-scan': handleSecurityScan,
  'ct-log-check': handleCtLogCheck,
  'vulnerability-scan': handleVulnerabilityScan,
  'config-drift-scan': handleConfigDriftScan,
  'acme-renewal': handleAcmeRenewal,
  'db-migration': handleDbMigration,
  'app-rollback': handleAppRollback,
  'app-preview': handleAppPreview,
  'anonymize-audit-logs': handleAnonymizeAuditLogs,
  'org-data-export': handleOrgDataExport,
  'export-cleanup': handleExportCleanup,
  'support-sla-monitor': handleSupportSlaMonitor,
};

// Track running jobs for cancellation
const runningJobs = new Map<string, { cancel: () => void }>();

export function cancelRunningJob(jobId: string): boolean {
  const entry = runningJobs.get(jobId);
  if (entry) {
    entry.cancel();
    runningJobs.delete(jobId);
    return true;
  }
  return false;
}

const SLOW_JOB_TYPES = new Set([
  'deploy-service',
  'destroy-service',
  'start-service',
  'stop-service',
  'restart-service',
  'backup-create',
  'backup-restore',
  'backup-replication',
  'backup-verify',
  'backup-restore-drill',
  'adopt-server',
  'harden-server',
  'server-disk-cleanup',
  'server-ssh-key-rotation',
  'vm-snapshot',
  'db-migration',
  'service-task',
  'apex-git-sync',
  'apex-update',
  'apex-workspace',
  'apex-logs-collect',
  'apex-backup-drill',
  'app-rollback',
  'app-preview',
  'rotate-all-secrets',
]);

async function runJob(job: Job): Promise<void> {
  const handler = handlers[job.name];

  if (!handler) {
    throw new Error(`Unknown job type: ${job.name}`);
  }

  let { jobId, orgId } = job.data;

  // Pure system jobs (health-check, backup-cleanup) don't track status in DB
  const isSystemJob = [
    'health-check',
    'backup-cleanup',
    'refresh-geoip',
    'apex-logs-collect',
    'service-task',
    'anonymize-audit-logs',
    'support-sla-monitor',
  ].includes(job.name);

  if (isSystemJob) {
    try {
      await jobContext.run({ correlationId: job.data?.correlationId }, () => handler(job));
    } catch (err) {
      logger.error(`System job ${job.name} failed:`, err instanceof Error ? err.message : err);
    }
    return;
  }

  // Scheduled backups are registered with a synthetic jobId (`sched-*`)
  // because the BullMQ repeatable is set up once at schedule creation.
  // Materialize a real Job record here so status tracking and JobLogger
  // writes work normally.
  if (jobId?.startsWith('sched-')) {
    const org = await organizationRepository.findFirst();
    const created = await jobRepository.create({
      data: {
        orgId: org?.id ?? '',
        type: job.name === 'backup-create' ? 'BACKUP_CREATE' : 'BACKUP_RESTORE',
        status: 'PENDING',
        payload: job.data as object,
      },
    });
    jobId = created.id;
    job.data.jobId = created.id;
    orgId = orgId ?? org?.id;
  }

  // Register for cancellation
  let cancelled = false;
  registerJobSignal(jobId);
  runningJobs.set(jobId, {
    cancel: () => {
      cancelled = true;
      abortJobSignal(jobId);
    },
  });

  // Update job status to running (clear any error from previous attempt)
  await jobRepository.update({
    where: { id: jobId },
    data: {
      status: 'RUNNING',
      startedAt: new Date(),
      error: null,
    },
  });

  emitJobStatus(jobId, 'RUNNING');

  try {
    await jobContext.run({ correlationId: job.data?.correlationId }, () => handler(job));

    if (cancelled) {
      await jobRepository.update({
        where: { id: jobId },
        data: { status: 'CANCELLED', completedAt: new Date() },
      });
      // Mark associated service as FAILED so it doesn't block future deploys
      if (job.data.serviceId) {
        await serviceRepository.updateMany({
          where: { id: job.data.serviceId, status: { in: ['PENDING', 'DEPLOYING'] } },
          data: { status: 'ERROR' },
        });
      }
      emitJobStatus(jobId, 'CANCELLED');
      await sendJobStatusEmail(jobId, 'CANCELLED');
      return;
    }

    // Mark job as completed
    await jobRepository.update({
      where: { id: jobId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        progress: 100,
      },
    });

    emitJobStatus(jobId, 'COMPLETED');

    // Audit + email on success
    await audit(
      { orgId },
      {
        action: 'SERVICE_DEPLOYED',
        resource: 'job',
        resourceId: jobId,
        details: { type: job.name, status: 'COMPLETED' },
      }
    );

    await sendJobStatusEmail(jobId, 'COMPLETED');

    // Dispatch event-driven webhooks
    if (orgId) {
      const eventPayload: Record<string, unknown> = {
        jobId,
        type: job.name,
        serviceId: job.data.serviceId,
        serverId: job.data.serverId,
      };
      await dispatchWebhook('job.completed', orgId, eventPayload);
      if (job.name === 'deploy-service' && job.data.serviceId) {
        await dispatchWebhook('service.deployed', orgId, { serviceId: job.data.serviceId });
      }
      if (job.name === 'destroy-service' && job.data.serviceId) {
        await dispatchWebhook('service.destroyed', orgId, { serviceId: job.data.serviceId });
      }
      if (job.name === 'backup-create' && job.data.backupId) {
        await dispatchWebhook('backup.completed', orgId, { backupId: job.data.backupId });
      }
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown error';

    // BullMQ rethrows reach this catch on EVERY attempt. Only the final
    // attempt counts as the job's failure: intermediate attempts flip the
    // DB status back to RUNNING below, and notifications (email/webhook)
    // must not fire per-attempt — a job with 3 attempts used to send 3
    // failure emails and 3 webhook bursts.
    const maxAttempts = job.opts.attempts ?? 1;
    const isFinalAttempt = job.attemptsMade >= maxAttempts - 1;

    if (!isFinalAttempt) {
      // Intermediate failure: reset status so the retry's RUNNING update
      // starts from a clean state, then rethrow for BullMQ's backoff.
      await jobRepository
        .update({ where: { id: jobId }, data: { status: 'PENDING', error: null } })
        .catch(() => {});
      runningJobs.delete(jobId);
      unregisterJobSignal(jobId);
      throw err;
    }

    // Mark job as failed (final attempt)
    await jobRepository.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        error: errorMessage,
      },
    });

    // Mark associated service as ERROR so it doesn't block future deploys
    if (job.data.serviceId) {
      await serviceRepository.updateMany({
        where: { id: job.data.serviceId, status: { in: ['PENDING', 'DEPLOYING'] } },
        data: { status: 'ERROR' },
      });
    }

    emitJobStatus(jobId, 'FAILED', { error: errorMessage });

    // Audit + email on failure
    await audit(
      { orgId },
      {
        action: 'SERVICE_DEPLOYED',
        resource: 'job',
        resourceId: jobId,
        details: { type: job.name, status: 'FAILED' },
        error: errorMessage,
        success: false,
      }
    );

    await sendJobStatusEmail(jobId, 'FAILED', errorMessage);

    // Dispatch event-driven webhooks
    if (orgId) {
      const eventPayload: Record<string, unknown> = {
        jobId,
        type: job.name,
        serviceId: job.data.serviceId,
        serverId: job.data.serverId,
        error: errorMessage,
      };
      await dispatchWebhook('job.failed', orgId, eventPayload);
      if (job.name === 'backup-create' && job.data.backupId) {
        await dispatchWebhook('backup.failed', orgId, {
          backupId: job.data.backupId,
          error: errorMessage,
        });
      }
    }

    throw err;
  } finally {
    runningJobs.delete(jobId);
    unregisterJobSignal(jobId);
  }
}

export function setupJobProcessor(): { close: () => Promise<void> } {
  // Initialize email transport for notifications
  initializeEmail().catch((err) => logger.error('Failed to initialize email:', err));

  // Fast queue: short, frequent jobs (health checks, scans, notifications).
  // High concurrency, short lock duration because these should finish quickly.
  const fastWorker = new Worker('{orchestrator-jobs-fast}', runJob, {
    connection: redis,
    concurrency: 8,
    lockDuration: 5 * 60 * 1000, // 5 minutes
    stalledInterval: 30 * 1000, // 30 seconds
  });

  // Slow queue: long-running infrastructure operations (deploy, backup, etc.).
  // Low concurrency, long lock duration so SSH/terraform ops don't stall.
  const slowWorker = new Worker('{orchestrator-jobs-slow}', runJob, {
    connection: redis,
    concurrency: 2,
    lockDuration: 30 * 60 * 1000, // 30 minutes
    stalledInterval: 60 * 1000, // 60 seconds
  });

  function attachWorkerLogging(worker: Worker) {
    worker.on('completed', (job) => {
      logger.log(`Job ${job.name} completed: ${job.id}`);
    });
    worker.on('failed', (job, err) => {
      logger.error(`Job ${job?.name} failed: ${job?.id}`, err);
    });
  }
  attachWorkerLogging(fastWorker);
  attachWorkerLogging(slowWorker);

  // Startup cleanup: if the worker was killed (orchestrator redeploy,
  // crash, OOM), any jobs that were RUNNING at the time are now orphaned
  // — no worker will ever finish or fail them. Mark them as FAILED on
  // startup so the UI doesn't show a permanently-stuck "Running 10%" job.
  // Runs async (fire-and-forget) because setupJobProcessor is synchronous.
  (async () => {
    try {
      const staleJobs = await jobRepository.updateMany({
        where: { status: 'RUNNING' },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          error: 'Worker was restarted while this job was running. The job did not complete.',
        },
      });
      if (staleJobs.count > 0) {
        logger.log(`Startup cleanup: marked ${staleJobs.count} stale RUNNING job(s) as FAILED`);
      }
      const staleBackups = await backupRepository.updateMany({
        where: { status: 'RUNNING' },
        data: { status: 'FAILED', error: 'Worker restarted during backup' },
      });
      if (staleBackups.count > 0) {
        logger.log(
          `Startup cleanup: marked ${staleBackups.count} stale RUNNING backup(s) as FAILED`
        );
      }

      // One-time backfill: apex services deployed before the deploy engine
      // learned the web_vm_ip fallback have ipAddress = NULL, which excludes
      // them from CF DNS, Traefik routing, and generic health probes.
      const { backfillApexIpAddresses } = await import('../services/apex/common.js');
      const backfilled = await backfillApexIpAddresses();
      if (backfilled > 0) {
        logger.log(`Startup backfill: set ipAddress on ${backfilled} APEX service(s)`);
      }
    } catch (err) {
      logger.error('Startup cleanup failed:', err);
    }
  })();

  logger.log('Job processor started');

  // Initialize backup schedules
  initializeBackupSchedules().catch((err) =>
    logger.error('Failed to initialize backup schedules:', err)
  );

  return {
    close: async () => {
      await fastWorker.close();
      await slowWorker.close();
    },
  };
}

/**
 * Seed default backup schedules and register BullMQ repeatable jobs.
 */
// F-P3-009: read a default retention value from env, clamped to the global
// maximum policy. Returns fallback if the env var is missing or invalid.
function getEnvRetention(envVar: string, fallback: number): number {
  const maxRetention = Number(process.env.MAX_BACKUP_RETENTION_DAYS) || 0;
  const configured = Number(process.env[envVar]);
  const value = Number.isFinite(configured) && configured > 0 ? configured : fallback;
  return maxRetention > 0 ? Math.min(value, maxRetention) : value;
}

async function initializeBackupSchedules() {
  const { Queue } = await import('bullmq');
  const { jobQueue } = await import('../lib/queue.js');

  // Default schedules (created on first run)
  const defaults: Array<{
    name: string;
    type:
      | 'POSTGRES_DUMP'
      | 'POSTGRES_BASEBACKUP'
      | 'TF_STATE'
      | 'OPENBAO_SNAPSHOT'
      | 'VM_SNAPSHOT'
      | 'SERVICE_DATA'
      | 'CONFIG_FILES'
      | 'ORACLE_EXPDB'
      | 'APEX_EXPORT';
    cron: string;
    retention: number;
  }> = [
    {
      name: 'postgres-daily',
      type: 'POSTGRES_DUMP',
      cron: '0 2 * * *',
      retention: getEnvRetention('BACKUP_RETENTION_POSTGRES_DAILY', 7),
    },
    {
      name: 'postgres-basebackup-weekly',
      type: 'POSTGRES_BASEBACKUP',
      cron: '0 1 * * 0',
      retention: getEnvRetention('BACKUP_RETENTION_POSTGRES_BASEBACKUP', 28),
    },
    {
      name: 'tfstate-daily',
      type: 'TF_STATE',
      cron: '0 2 * * *',
      retention: getEnvRetention('BACKUP_RETENTION_TFSTATE_DAILY', 7),
    },
    {
      name: 'openbao-daily',
      type: 'OPENBAO_SNAPSHOT',
      cron: '0 3 * * *',
      retention: getEnvRetention('BACKUP_RETENTION_OPENBAO_DAILY', 7),
    },
    {
      name: 'vm-snapshots-weekly',
      type: 'VM_SNAPSHOT',
      cron: '0 4 * * 0',
      retention: getEnvRetention('BACKUP_RETENTION_VM_SNAPSHOTS', 28),
    },
    {
      name: 'service-data-daily',
      type: 'SERVICE_DATA',
      cron: '0 4 * * *',
      retention: getEnvRetention('BACKUP_RETENTION_SERVICE_DATA', 14),
    },
    {
      name: 'apex-export-daily',
      type: 'APEX_EXPORT',
      cron: '0 5 * * *',
      retention: getEnvRetention('BACKUP_RETENTION_APEX_EXPORT', 14),
    },
    {
      name: 'oracle-expdp-weekly',
      type: 'ORACLE_EXPDB',
      cron: '0 6 * * 0',
      retention: getEnvRetention('BACKUP_RETENTION_ORACLE_EXPDP', 28),
    },
  ];

  for (const def of defaults) {
    const existing = await backupScheduleRepository.findUnique({ where: { name: def.name } });
    if (!existing) {
      await backupScheduleRepository.create({
        data: {
          name: def.name,
          type: def.type,
          cronExpression: def.cron,
          retentionDays: def.retention,
          enabled: false, // Disabled by default — user enables in Settings
        },
      });
    }
  }

  // Register repeatable jobs for enabled schedules
  const schedules = await backupScheduleRepository.findMany({ where: { enabled: true } });

  for (const schedule of schedules) {
    await jobQueue.add(
      'backup-create',
      { jobId: `sched-${schedule.id}`, backupType: schedule.type, scheduleId: schedule.id },
      {
        repeat: { pattern: schedule.cronExpression },
        jobId: `backup-schedule-${schedule.id}`,
      }
    );
  }

  // Cleanup job — always enabled
  await jobQueue.add(
    'backup-cleanup',
    { jobId: 'backup-cleanup' },
    {
      repeat: { pattern: '0 5 * * *' },
      jobId: 'backup-cleanup-daily',
    }
  );

  // Data-export archive cleanup — always enabled (F-P3-003)
  await jobQueue.add(
    'export-cleanup',
    { jobId: 'export-cleanup' },
    {
      repeat: { pattern: '0 6 * * *' },
      jobId: 'export-cleanup-daily',
    }
  );

  // Daily backup verification — picks the most recent completed backup
  await jobQueue.add(
    'backup-verify',
    { jobId: 'backup-verify-daily' },
    {
      repeat: { pattern: '0 2 * * *' },
      jobId: 'backup-verify-daily',
    }
  );

  // Weekly restore drill — restores the latest Postgres dump to an isolated
  // container and runs a smoke test (F-P6-005).
  await jobQueue.add(
    'backup-restore-drill',
    { jobId: 'backup-restore-drill-weekly' },
    {
      repeat: { pattern: '0 4 * * 0' },
      jobId: 'backup-restore-drill-weekly',
    }
  );

  if (schedules.length > 0) {
    logger.log(`Backup scheduling: ${schedules.length} active schedule(s)`);
  }

  // --- Health check repeatable job ---
  await jobQueue.add(
    'health-check',
    { jobId: 'health-check' },
    {
      repeat: { every: 60_000 },
      jobId: 'health-check-loop',
    }
  );

  // --- GeoLite2 refresh repeatable: Sundays 04:30 UTC ---
  // System job (no DB tracking). Skipped silently when MAXMIND_* env vars
  // are missing — handler raises and BullMQ logs.
  await jobQueue.add(
    'refresh-geoip',
    { jobId: 'refresh-geoip' },
    {
      repeat: { pattern: '30 4 * * 0' },
      jobId: 'refresh-geoip-weekly',
    }
  );

  // --- APEX log aggregation repeatable: every 5 minutes ---
  // System job (no DB tracking). Collects Tomcat/ORDS/alert-log entries
  // from running APEX services into ServiceLog.
  await jobQueue.add(
    'apex-logs-collect',
    { jobId: 'apex-logs-collect' },
    {
      repeat: { every: 5 * 60_000 },
      jobId: 'apex-logs-collect-loop',
    }
  );

  // --- Audit log PII anonymization: daily at 03:00 UTC ---
  // System job (no DB tracking). Strips userEmail/ipAddress/userAgent from
  // audit rows older than AUDIT_LOG_RETENTION_DAYS (default 90).
  await jobQueue.add(
    'anonymize-audit-logs',
    { jobId: 'anonymize-audit-logs' },
    {
      repeat: { pattern: '0 3 * * *' },
      jobId: 'anonymize-audit-logs-daily',
    }
  );

  // --- Support SLA monitoring: every 15 minutes (F-P8-006) ---
  await jobQueue.add(
    'support-sla-monitor',
    { jobId: 'support-sla-monitor' },
    {
      repeat: { every: 15 * 60_000 },
      jobId: 'support-sla-monitor-loop',
    }
  );

  // --- Per-service scheduled tasks (user-defined cron) ---
  const { registerServiceTask } = await import('./service-task-registry.js');
  const serviceTasks = await serviceTaskRepository.findMany({ where: { enabled: true } });
  for (const task of serviceTasks) {
    await registerServiceTask(task);
  }
  if (serviceTasks.length > 0) {
    logger.log(`Service tasks: ${serviceTasks.length} active schedule(s)`);
  }

  // Seed default alert rules
  (async () => {
    const { MonitorService } = await import('../services/monitor.js');
    const monitor = new MonitorService();
    await monitor.seedDefaultRules();
    await monitor.seedApexRules();
  })().catch((err) => logger.error('Failed to seed alert rules:', err));
}
