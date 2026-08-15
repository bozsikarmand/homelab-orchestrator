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

import { serviceRepository } from '../repositories/service.js';

vi.mock('../middleware/auth.js', () => ({
  authenticate: vi.fn((req, res, next) => {
    res.status(401).send('Unauthorized');
  }),
}));

import request from 'supertest';
import express from 'express';
import { metricsRouter } from './metrics.js';
import { requestLogger } from '../middleware/requestLogger.js';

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
    process.env.METRICS_TOKEN = 'change-me-in-development';

    // Need a fresh import to pick up the token; recreate router by reloading module
    const { metricsRouter: freshRouter } = await import('./metrics.js');
    const app = express();
    app.use('/metrics', freshRouter);

    const res = await request(app)
      .get('/metrics')
      .set('Authorization', 'Bearer change-me-in-development');
    expect(res.status).toBe(200);
    expect(res.text).toContain('homelab_services_total');
  });

  it('rejects a wrong-length token without exposing length via timing (F-P6-003)', async () => {
    process.env.METRICS_TOKEN = 'change-me-in-development';

    const { metricsRouter: freshRouter } = await import('./metrics.js');
    const app = express();
    app.use('/metrics', freshRouter);

    const res = await request(app).get('/metrics').set('Authorization', 'Bearer wrong');
    expect(res.status).toBe(403);
  });

  it('caches metrics to avoid recomputing DB aggregates on every scrape (F-P7-003)', async () => {
    process.env.METRICS_TOKEN = 'change-me-in-development';
    process.env.METRICS_CACHE_TTL_MS = '1000';

    const { metricsRouter: freshRouter, clearMetricsCache } = await import('./metrics.js');
    clearMetricsCache();

    const app = express();
    app.use('/metrics', freshRouter);

    const res1 = await request(app)
      .get('/metrics')
      .set('Authorization', 'Bearer change-me-in-development');
    expect(res1.status).toBe(200);

    const res2 = await request(app)
      .get('/metrics')
      .set('Authorization', 'Bearer change-me-in-development');
    expect(res2.status).toBe(200);
    expect(res2.text).toBe(res1.text);

    // Repository aggregate calls should not scale linearly with scrapes
    expect(serviceRepository.groupBy).toHaveBeenCalledTimes(1);
  });

  it('includes Prometheus HTTP request counters and histogram (F-P6-006)', async () => {
    process.env.METRICS_TOKEN = 'change-me-in-development';

    const app = express();
    app.use(requestLogger);
    app.get('/test-metric', (_req, res, _next) => res.status(200).send('ok'));
    await request(app).get('/test-metric');

    const metricsApp = express();
    metricsApp.use('/metrics', metricsRouter);

    const res = await request(metricsApp)
      .get('/metrics')
      .set('Authorization', 'Bearer change-me-in-development');
    expect(res.status).toBe(200);
    expect(res.text).toContain('homelab_http_requests_total');
    expect(res.text).toContain('homelab_http_request_duration_seconds_bucket');
    expect(res.text).toContain('homelab_http_request_duration_seconds_sum');
  });
});
