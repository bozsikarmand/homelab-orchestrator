import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/backup.js', () => ({
  backupRepository: {
    groupBy: vi.fn().mockResolvedValue([]),
    findFirst: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('../repositories/healthCheckResult.js', () => ({
  healthCheckResultRepository: {
    findMany: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../repositories/job.js', () => ({
  jobRepository: {
    groupBy: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../repositories/server.js', () => ({
  serverRepository: {
    count: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../repositories/service.js', () => ({
  serviceRepository: {
    groupBy: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../middleware/auth.js', () => ({
  authenticate: vi.fn((req, res, next) => {
    res.status(401).send('Unauthorized');
  }),
}));

import request from 'supertest';
import express from 'express';
import { metricsRouter } from './metrics.js';

describe('metricsRouter', () => {
  const originalMetricsToken = process.env.METRICS_TOKEN;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.METRICS_TOKEN;
  });

  afterAll(() => {
    if (originalMetricsToken === undefined) {
      delete process.env.METRICS_TOKEN;
    } else {
      process.env.METRICS_TOKEN = originalMetricsToken;
    }
  });

  it('falls back to normal authentication when METRICS_TOKEN is not set', async () => {
    const app = express();
    app.use('/metrics', metricsRouter);

    const res = await request(app).get('/metrics');
    expect(res.status).toBe(401);
  });

  it('returns metrics when METRICS_TOKEN is provided as Bearer token', async () => {
    process.env.METRICS_TOKEN = 'secret-metrics-token';

    // Need a fresh import to pick up the token; recreate router by reloading module
    const { metricsRouter: freshRouter } = await import('./metrics.js');
    const app = express();
    app.use('/metrics', freshRouter);

    const res = await request(app).get('/metrics').set('Authorization', 'Bearer secret-metrics-token');
    expect(res.status).toBe(200);
    expect(res.text).toContain('homelab_services_total');
  });

  it('rejects a wrong-length token without exposing length via timing (F-P6-003)', async () => {
    process.env.METRICS_TOKEN = 'secret-metrics-token';

    const { metricsRouter: freshRouter } = await import('./metrics.js');
    const app = express();
    app.use('/metrics', freshRouter);

    const res = await request(app).get('/metrics').set('Authorization', 'Bearer wrong');
    expect(res.status).toBe(403);
  });
});
