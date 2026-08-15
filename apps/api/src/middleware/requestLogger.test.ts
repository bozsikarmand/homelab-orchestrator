import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { requestLogger, getRequestMetrics, resetMetrics } from './requestLogger.js';

describe('requestLogger (F-P6-006)', () => {
  beforeEach(() => {
    resetMetrics();
  });

  it('tracks request counts and duration histogram buckets', async () => {
    const app = express();
    app.use(requestLogger);
    app.get('/test', (_req, res) => res.status(200).json({ ok: true }));
    app.get('/error', (_req, res) => res.status(500).send('error'));

    await request(app).get('/test');
    await request(app).get('/test');
    await request(app).get('/error').expect(500);

    const metrics = getRequestMetrics();
    expect(metrics.total).toBe(3);
    expect(metrics.errors).toBe(1);
    expect(metrics.byMethod.GET).toBe(3);
    expect(metrics.byStatus[200]).toBe(2);
    expect(metrics.byStatus[500]).toBe(1);
    expect(metrics.durationCount).toBe(3);
    expect(metrics.durationSumSeconds).toBeGreaterThan(0);
    expect(Object.keys(metrics.durationBuckets).length).toBeGreaterThan(0);
  });

  it('resets all counters', async () => {
    const app = express();
    app.use(requestLogger);
    app.get('/test', (_req, res) => res.send('ok'));
    await request(app).get('/test');

    resetMetrics();
    const metrics = getRequestMetrics();
    expect(metrics.total).toBe(0);
    expect(metrics.durationCount).toBe(0);
  });
});
