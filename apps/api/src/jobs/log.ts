import { jobRepository } from '../repositories/job.js';
import { jobLogRepository } from '../repositories/jobLog.js';
import { emitJobLog, emitJobStatus } from '../routes/events.js';
import type { LogLevel } from '../generated/prisma/client.js';
import { jobContext } from '../middleware/requestLogger.js';

/**
 * Helper for job handlers to write logs that are persisted AND streamed via SSE.
 */
export class JobLogger {
  private correlationId?: string;

  constructor(
    private jobId: string,
    correlationId?: string
  ) {
    this.correlationId = correlationId ?? jobContext.getStore()?.correlationId;
  }

  async log(level: LogLevel, message: string, metadata?: Record<string, unknown>): Promise<void> {
    // System jobs (support-sla-monitor, health-check, …) run without a
    // materialized Job row — persisting their logs violates the
    // job_logs_jobId_fkey constraint on every line. Stream them live only.
    if (this.jobId.startsWith('system-') || this.jobId.startsWith('sched-')) {
      emitJobLog(this.jobId, {
        id: `system-${Date.now()}`,
        level,
        message,
        createdAt: new Date(),
      });
      return;
    }

    let entry;
    try {
      entry = await jobLogRepository.create({
        data: {
          jobId: this.jobId,
          level,
          message,
          metadata: {
            ...(metadata ?? {}),
            ...(this.correlationId ? { correlationId: this.correlationId } : {}),
          } as any,
        },
      });
    } catch {
      // The job row may have been cleaned up while a worker was still
      // draining (graceful shutdown). Streaming the line is enough.
      emitJobLog(this.jobId, {
        id: `orphan-${Date.now()}`,
        level,
        message,
        createdAt: new Date(),
      });
      return;
    }

    emitJobLog(this.jobId, {
      id: entry.id,
      level,
      message,
      createdAt: entry.createdAt,
    });
  }

  async debug(message: string, metadata?: Record<string, unknown>): Promise<void> {
    return this.log('DEBUG', message, metadata);
  }

  async info(message: string, metadata?: Record<string, unknown>): Promise<void> {
    return this.log('INFO', message, metadata);
  }

  async warn(message: string, metadata?: Record<string, unknown>): Promise<void> {
    return this.log('WARN', message, metadata);
  }

  async error(message: string, metadata?: Record<string, unknown>): Promise<void> {
    return this.log('ERROR', message, metadata);
  }

  /**
   * Update the job's progress and emit via SSE.
   */
  async progress(percent: number): Promise<void> {
    await jobRepository.update({
      where: { id: this.jobId },
      data: { progress: Math.min(100, Math.max(0, Math.round(percent))) },
    });

    emitJobStatus(this.jobId, 'RUNNING', { progress: percent });
  }
}
