import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../repositories/job.js', () => ({ jobRepository: { create: vi.fn() } }));
vi.mock('../repositories/service.js', () => ({ serviceRepository: { findUnique: vi.fn() } }));

vi.mock('../lib/queue.js', () => ({
  jobQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { serviceRepository } from '../repositories/service.js';
import { jobRepository } from '../repositories/job.js';
import { jobQueue } from '../lib/queue.js';
import { webhooksRouter } from './webhooks.js';

const services = serviceRepository as any;
const jobs = jobRepository as any;
const queueAdd = jobQueue.add as any;

const SECRET = 'w'.repeat(48);

function primeApp(overrides: Record<string, unknown> = {}) {
  services.findUnique.mockResolvedValue({
    id: 'svc-1',
    orgId: 'org-1',
    serverId: 'srv-1',
    catalogSlug: 'app',
    status: 'RUNNING',
    config: { git_branch: 'main', webhook_secret: SECRET },
    ...overrides,
  });
  jobs.create.mockResolvedValue({ id: 'job-1' });
}

let app: express.Express;

beforeEach(() => {
  vi.clearAllMocks();
  app = express();
  app.use(express.json());
  app.use('/webhooks', webhooksRouter);
});

describe('git webhook route', () => {
  it('rejects missing, unknown-service and wrong-token requests', async () => {
    expect((await request(app).post('/webhooks/git/svc-1').send({})).status).toBe(401);

    services.findUnique.mockResolvedValue(null);
    expect(
      (
        await request(app)
          .post('/webhooks/git/svc-1')
          .set('Authorization', `Bearer ${SECRET}`)
          .send({})
      ).status
    ).toBe(404);

    primeApp();
    expect(
      (await request(app).post('/webhooks/git/svc-1').set('Authorization', 'Bearer nope').send({}))
        .status
    ).toBe(403);
  });

  it('rejects redeploys of stopped apps', async () => {
    primeApp({ status: 'STOPPED' });
    const res = await request(app)
      .post('/webhooks/git/svc-1')
      .set('Authorization', `Bearer ${SECRET}`)
      .send({});
    expect(res.status).toBe(409);
  });

  it('queues a preview deploy for GitHub PR events', async () => {
    primeApp();
    const res = await request(app)
      .post('/webhooks/git/svc-1')
      .set('Authorization', `Bearer ${SECRET}`)
      .set('X-GitHub-Event', 'pull_request')
      .send({ action: 'opened', pull_request: { number: 42, head: { sha: 'abc123' } } });

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ queued: true, preview: '42', action: 'deploy' });
    expect(queueAdd).toHaveBeenCalledWith(
      'app-preview',
      expect.objectContaining({
        serviceId: 'svc-1',
        pr: '42',
        refspec: 'pull/42/head',
        sha: 'abc123',
        action: 'deploy',
        provider: 'github',
      }),
      { attempts: 1 }
    );
  });

  it('queues a preview cleanup when a GitHub PR closes', async () => {
    primeApp();
    const res = await request(app)
      .post('/webhooks/git/svc-1')
      .set('Authorization', `Bearer ${SECRET}`)
      .set('X-GitHub-Event', 'pull_request')
      .send({ action: 'closed', pull_request: { number: 7, head: { sha: 'def456' } } });

    expect(res.body).toEqual({ queued: true, preview: '7', action: 'cleanup' });
    expect(queueAdd).toHaveBeenCalledWith(
      'app-preview',
      expect.objectContaining({ action: 'cleanup', refspec: 'pull/7/head' }),
      { attempts: 1 }
    );
  });

  it('ignores pushes to other branches and queues the watched branch', async () => {
    primeApp();
    const ignored = await request(app)
      .post('/webhooks/git/svc-1')
      .set('Authorization', `Bearer ${SECRET}`)
      .set('X-GitHub-Event', 'push')
      .send({ ref: 'refs/heads/develop' });
    expect(ignored.body).toEqual({
      queued: false,
      reason: 'ignored ref: refs/heads/develop (watching main)',
    });
    expect(queueAdd).not.toHaveBeenCalled();

    const accepted = await request(app)
      .post('/webhooks/git/svc-1')
      .set('Authorization', `Bearer ${SECRET}`)
      .set('X-GitHub-Event', 'push')
      .send({ ref: 'refs/heads/main' });
    expect(accepted.status).toBe(202);
    expect(queueAdd).toHaveBeenCalledWith(
      'deploy-service',
      expect.objectContaining({ serviceId: 'svc-1', catalogSlug: 'app' }),
      { attempts: 1 }
    );
  });

  it('ignores non-push GitHub events', async () => {
    primeApp();
    const res = await request(app)
      .post('/webhooks/git/svc-1')
      .set('Authorization', `Bearer ${SECRET}`)
      .set('X-GitHub-Event', 'star')
      .send({});
    expect(res.body).toEqual({ queued: false, reason: 'ignored event: star' });
  });

  it('handles GitLab merge request hooks', async () => {
    primeApp();
    const res = await request(app)
      .post('/webhooks/git/svc-1')
      .set('Authorization', `Bearer ${SECRET}`)
      .set('X-GitLab-Event', 'Merge Request Hook')
      .send({
        object_attributes: { iid: 5, action: 'merge', last_commit: { id: '9999' } },
      });

    expect(res.body).toEqual({ queued: true, preview: '5', action: 'cleanup' });
    expect(queueAdd).toHaveBeenCalledWith(
      'app-preview',
      expect.objectContaining({ refspec: 'merge-requests/5/head', provider: 'gitlab' }),
      { attempts: 1 }
    );
  });
});
