import { vi, describe, it, expect, beforeEach } from 'vitest';
import http from 'http';
import request from 'supertest';
import express from 'express';

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => {
    // keep a user pre-seeded by the test (e.g. platform admin)
    req.user = req.user ?? {
      userId: 'user-1',
      orgId: 'org-1',
      orgRole: 'ADMIN',
      isPlatformAdmin: false,
    };
    next();
  },
  requirePlatformAdmin: (req: any, _res: any, next: any) => next(),
  requireResourceScope: () => (_req: any, _res: any, next: any) => next(),
  requireMfa: () => (_req: any, _res: any, next: any) => next(),
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/job.js', () => ({ jobRepository: repoMockH(['findUnique']) }));
vi.mock('../repositories/jobLog.js', () => ({ jobLogRepository: repoMockH(['findMany']) }));
vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: repoMockH(['findUnique']),
}));

vi.mock('../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { jobRepository } from '../repositories/job.js';
import { jobLogRepository } from '../repositories/jobLog.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { eventsRouter } from './events.js';

const jobs = jobRepository as any;
const logs = jobLogRepository as any;
const members = orgMemberRepository as any;

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  app = express();
  app.use('/events', eventsRouter);
});

describe('job log SSE endpoint', () => {
  it('404s for unknown jobs', async () => {
    jobs.findUnique.mockResolvedValue(null);
    const res = await request(app).get('/events/jobs/nope/logs');
    expect(res.status).toBe(404);
  });

  it('denies access to non-members of the job org', async () => {
    jobs.findUnique.mockResolvedValue({ id: 'j1', orgId: 'org-2', status: 'RUNNING' });
    members.findUnique.mockResolvedValue(null);

    const res = await request(app).get('/events/jobs/j1/logs');
    expect(res.status).toBe(403);
  });

  it('lets platform admins stream without membership', async () => {
    jobs.findUnique.mockResolvedValue({
      id: 'j1',
      orgId: 'org-2',
      status: 'RUNNING',
      progress: 10,
    });
    logs.findMany.mockResolvedValue([{ id: 'l1', message: 'step 1' }]);

    const adminApp = express();
    adminApp.use(
      '/events',
      (req: any, _res: any, next: any) => {
        req.user = { userId: 'admin', isPlatformAdmin: true };
        next();
      },
      eventsRouter
    );
    const server = adminApp.listen(0);
    const port = (server.address() as any).port;

    try {
      // RUNNING jobs keep the SSE connection open — collect the initial
      // burst with a raw client and destroy the socket
      const body = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const req = http.get(`http://127.0.0.1:${port}/events/jobs/j1/logs`, (res: any) => {
          res.on('data', (c: Buffer) => {
            chunks.push(c);
            if (Buffer.concat(chunks).toString().includes('event: status')) {
              req.destroy();
              resolve(Buffer.concat(chunks).toString());
            }
          });
          res.on('error', reject);
        });
        req.on('error', (err: any) => {
          if (err.code === 'ECONNRESET') resolve(Buffer.concat(chunks).toString());
          else reject(err);
        });
        req.setTimeout(5000, () => {
          req.destroy();
          resolve(Buffer.concat(chunks).toString());
        });
      });

      expect(body).toContain('event: connected');
      expect(body).toContain('step 1');
      expect(body).toContain('event: status');
      // membership was never queried for platform admins
      expect(members.findUnique).not.toHaveBeenCalled();
    } finally {
      // the SSE socket is still open — force-close it before closing
      (server as any).closeAllConnections?.();
      server.close();
    }
  }, 15000);

  it('replays history and closes finished jobs immediately', async () => {
    jobs.findUnique.mockResolvedValue({
      id: 'j1',
      orgId: 'org-1',
      status: 'COMPLETED',
      progress: 100,
      error: null,
    });
    members.findUnique.mockResolvedValue({ role: 'ADMIN' });
    logs.findMany.mockResolvedValue([
      { id: 'l1', message: 'first' },
      { id: 'l2', message: 'second' },
    ]);

    const res = await request(app).get('/events/jobs/j1/logs');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.text).toContain('event: connected');
    expect(res.text).toContain('event: log');
    expect(res.text).toContain('first');
    expect(res.text).toContain('second');
    expect(res.text).toContain('event: status');
    expect(res.text).toContain('event: complete');
  });
});
