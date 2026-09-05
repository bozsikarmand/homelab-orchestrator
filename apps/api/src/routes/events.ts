import { jobRepository } from '../repositories/job.js';
import { jobLogRepository } from '../repositories/jobLog.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { logger } from '../lib/logger.js';
import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware/auth.js';

export const eventsRouter: Router = Router();

// Active SSE connections per job ID
const clients = new Map<string, Set<Response>>();

function safeWrite(client: Response, payload: string): boolean {
  if (client.writableEnded || client.destroyed) return false;
  try {
    return client.write(payload);
  } catch (err) {
    logger.warn('SSE write failed, evicting client:', err instanceof Error ? err.message : err);
    return false;
  }
}

function evictClient(jobId: string, client: Response): void {
  clients.get(jobId)?.delete(client);
  if (clients.get(jobId)?.size === 0) {
    clients.delete(jobId);
  }
}

function closeClient(jobId: string, client: Response): void {
  evictClient(jobId, client);
  if (!client.writableEnded) {
    try {
      client.end();
    } catch {
      // already closed
    }
  }
}

/**
 * SSE endpoint for streaming job logs in real time.
 *
 * GET /api/events/jobs/:jobId/logs
 */
eventsRouter.get('/jobs/:jobId/logs', authenticate, async (req: Request, res: Response) => {
  const jobId = (req.params as Record<string, string>).jobId;

  // Verify job exists and user has access (org membership)
  const job = await jobRepository.findUnique({
    where: { id: jobId },
  });

  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }

  // Check org access
  if (!req.user!.isPlatformAdmin) {
    const member = await orgMemberRepository.findUnique({
      where: { orgId_userId: { orgId: job.orgId, userId: req.user!.userId } },
    });
    if (!member) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }
  }

  // Setup SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  // Initial connection event
  safeWrite(res, `event: connected\ndata: ${JSON.stringify({ jobId })}\n\n`);

  // Replay existing logs
  // Replay only the tail of the history — streaming the full log table on
  // every SSE connect both slows the endpoint and delays live events.
  const existingLogs = await jobLogRepository.findMany({
    where: { jobId },
    orderBy: { createdAt: 'asc' },
    take: 500,
  });

  for (const log of existingLogs) {
    if (!safeWrite(res, `event: log\ndata: ${JSON.stringify(log)}\n\n`)) {
      res.end();
      return;
    }
  }

  // Current status
  if (
    !safeWrite(
      res,
      `event: status\ndata: ${JSON.stringify({ status: job.status, progress: job.progress })}\n\n`
    )
  ) {
    res.end();
    return;
  }

  // If job is already finished, close immediately
  if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(job.status)) {
    safeWrite(
      res,
      `event: complete\ndata: ${JSON.stringify({ status: job.status, error: job.error })}\n\n`
    );
    res.end();
    return;
  }

  // Register for live updates
  if (!clients.has(jobId)) {
    clients.set(jobId, new Set());
  }
  clients.get(jobId)!.add(res);

  res.on('error', (err) => {
    logger.warn(`SSE response error for job ${jobId}:`, err.message);
    clearInterval(heartbeat);
    evictClient(jobId, res);
  });

  // Heartbeat every 30s
  const heartbeat = setInterval(() => {
    if (!safeWrite(res, ': heartbeat\n\n')) {
      clearInterval(heartbeat);
      closeClient(jobId, res);
    }
  }, 30_000);

  // Cleanup on disconnect
  const cleanup = () => {
    clearInterval(heartbeat);
    evictClient(jobId, res);
  };
  req.on('close', cleanup);
  req.socket.on('close', cleanup);
});

/**
 * Emit a log entry to all SSE clients watching a job.
 */
export function emitJobLog(
  jobId: string,
  log: {
    id: string;
    level: string;
    message: string;
    createdAt: Date;
  }
): void {
  const jobClients = clients.get(jobId);
  if (!jobClients) return;

  const data = JSON.stringify(log);
  for (const client of jobClients) {
    if (!safeWrite(client, `event: log\ndata: ${data}\n\n`)) {
      evictClient(jobId, client);
    }
  }
}

/**
 * Emit a status change to all SSE clients watching a job.
 * If the job is terminal, close all connections.
 */
export function emitJobStatus(
  jobId: string,
  status: string,
  extra?: { progress?: number; error?: string }
): void {
  const jobClients = clients.get(jobId);
  if (!jobClients) return;

  const data = JSON.stringify({ status, ...extra });
  for (const client of jobClients) {
    if (!safeWrite(client, `event: status\ndata: ${data}\n\n`)) {
      evictClient(jobId, client);
    }
  }

  if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(status)) {
    const completeData = JSON.stringify({ status, error: extra?.error });
    for (const client of jobClients) {
      safeWrite(client, `event: complete\ndata: ${completeData}\n\n`);
      closeClient(jobId, client);
    }
    clients.delete(jobId);
  }
}
