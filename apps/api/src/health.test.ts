import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

const mockPrismaQueryRaw = vi.hoisted(() => vi.fn().mockResolvedValue([{ '?column?': 1 }]));
const mockRedisPing = vi.hoisted(() => vi.fn().mockResolvedValue('PONG'));

vi.mock('./lib/prisma.js', () => ({
  prisma: {
    $queryRaw: mockPrismaQueryRaw,
  },
}));

vi.mock('./lib/redis.js', () => ({
  redis: {
    ping: mockRedisPing,
  },
}));

import { prisma } from './lib/prisma.js';
import { redis } from './lib/redis.js';

describe('health endpoints', () => {
  let app: express.Express;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrismaQueryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockRedisPing.mockResolvedValue('PONG');

    app = express();
    app.get('/health/live', (_req, res) => {
      res.json({ status: 'ok' });
    });
    app.get('/health/ready', async (_req, res) => {
      const checks: Record<string, boolean> = {};
      try {
        await prisma.$queryRaw`SELECT 1`;
        checks.database = true;
      } catch {
        checks.database = false;
      }
      try {
        await redis.ping();
        checks.redis = true;
      } catch {
        checks.redis = false;
      }
      checks.openbao = true;
      const healthy = checks.database && checks.redis && checks.openbao;
      res.status(healthy ? 200 : 503).json({ status: healthy ? 'ok' : 'degraded', checks });
    });
  });

  it('/health/live returns 200', async () => {
    const res = await request(app).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('/health/ready returns 200 when dependencies are healthy', async () => {
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.checks).toMatchObject({ database: true, redis: true });
  });

  it('/health/ready returns 503 when database is down', async () => {
    mockPrismaQueryRaw.mockRejectedValue(new Error('connection failed'));
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.database).toBe(false);
  });
});
