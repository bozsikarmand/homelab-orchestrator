import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma.js';
import { authenticate } from '../middleware/auth.js';

export const eventsRouter: Router = Router();

// Active SSE connections per job ID
const clients = new Map<string, Set<Response>>();

/**
 * SSE endpoint for streaming job logs in real time.
 *
 * GET /api/events/jobs/:jobId/logs
 */
eventsRouter.get('/jobs/:jobId/logs', authenticate, async (req: Request, res: Response) => {
  const jobId = (req.params as Record<string, string>).jobId;

  // Verify job exists and user has access (org membership)
  const job = await prisma.job.findUnique({
    where: { id: jobId },
  });

  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }

  // Check org access
  if (!req.user!.isPlatformAdmin) {
    const member = await prisma.orgMember.findUnique({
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
  res.write(`event: connected\ndata: ${JSON.stringify({ jobId })}\n\n`);

  // Replay existing logs
  const existingLogs = await prisma.jobLog.findMany({
    where: { jobId },
    orderBy: { createdAt: 'asc' },
  });

  for (const log of existingLogs) {
    res.write(`event: log\ndata: ${JSON.stringify(log)}\n\n`);
  }

  // Current status
  res.write(`event: status\ndata: ${JSON.stringify({ status: job.status, progress: job.progress })}\n\n`);

  // If job is already finished, close immediately
  if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(job.status)) {
    res.write(`event: complete\ndata: ${JSON.stringify({ status: job.status, error: job.error })}\n\n`);
    res.end();
    return;
  }

  // Register for live updates
  if (!clients.has(jobId)) {
    clients.set(jobId, new Set());
  }
  clients.get(jobId)!.add(res);

  // Heartbeat every 30s
  const heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, 30_000);

  // Cleanup on disconnect
  req.on('close', () => {
    clearInterval(heartbeat);
    clients.get(jobId)?.delete(res);
    if (clients.get(jobId)?.size === 0) {
      clients.delete(jobId);
    }
  });
});

/**
 * Emit a log entry to all SSE clients watching a job.
 */
export function emitJobLog(jobId: string, log: {
  id: string;
  level: string;
  message: string;
  createdAt: Date;
}): void {
  const jobClients = clients.get(jobId);
  if (!jobClients) return;

  const data = JSON.stringify(log);
  for (const client of jobClients) {
    client.write(`event: log\ndata: ${data}\n\n`);
  }
}

/**
 * Emit a status change to all SSE clients watching a job.
 * If the job is terminal, close all connections.
 */
export function emitJobStatus(jobId: string, status: string, extra?: { progress?: number; error?: string }): void {
  const jobClients = clients.get(jobId);
  if (!jobClients) return;

  const data = JSON.stringify({ status, ...extra });
  for (const client of jobClients) {
    client.write(`event: status\ndata: ${data}\n\n`);
  }

  if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(status)) {
    const completeData = JSON.stringify({ status, error: extra?.error });
    for (const client of jobClients) {
      client.write(`event: complete\ndata: ${completeData}\n\n`);
      client.end();
    }
    clients.delete(jobId);
  }
}
