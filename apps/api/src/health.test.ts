import { vi, describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

const mockPrismaQueryRaw = vi.hoisted(() => vi.fn().mockResolvedValue([{ '?column?': 1 }]));
const mockRedisPing = vi.hoisted(() => vi.fn().mockResolvedValue('PONG'));
const mockOpenBaoHealthCheck = vi.hoisted(() => vi.fn().mockResolvedValue({ healthy: true }));
const mockGetOpenBaoClient = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ healthCheck: mockOpenBaoHealthCheck })
);
const mockIsSetupComplete = vi.hoisted(() => vi.fn().mockResolvedValue(false));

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

vi.mock('./services/openbao-factory.js', () => ({
  getOpenBaoClient: mockGetOpenBaoClient,
}));

vi.mock('./services/config.js', () => ({
  getConfigService: vi.fn(() => ({
    isSetupComplete: mockIsSetupComplete,
  })),
}));

describe('health endpoints', () => {
  let app: express.Express;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockPrismaQueryRaw.mockResolvedValue([{ '?column?': 1 }]);
    mockRedisPing.mockResolvedValue('PONG');
    mockOpenBaoHealthCheck.mockResolvedValue({ healthy: true });
    mockGetOpenBaoClient.mockResolvedValue({ healthCheck: mockOpenBaoHealthCheck });
    mockIsSetupComplete.mockResolvedValue(false);

    const { healthRouter } = await import('./routes/health.js');
    app = express();
    app.use('/health', healthRouter);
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
    expect(res.body.checks).toMatchObject({ database: true, redis: true, secretsManager: true });
  });

  it('/health/ready returns 503 when database is down', async () => {
    mockPrismaQueryRaw.mockRejectedValue(new Error('connection failed'));
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.database).toBe(false);
  });

  it('F-P6-002: treats unconfigured secrets manager as ready before setup completes', async () => {
    mockGetOpenBaoClient.mockResolvedValue(null);
    mockIsSetupComplete.mockResolvedValue(false);
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.checks.secretsManager).toBe(true);
  });

  it('F-P6-002: returns 503 when secrets manager is unavailable after setup completes', async () => {
    mockGetOpenBaoClient.mockResolvedValue(null);
    mockIsSetupComplete.mockResolvedValue(true);
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.secretsManager).toBe(false);
  });

  it('/health/ready returns 503 when secrets manager is unhealthy', async () => {
    mockOpenBaoHealthCheck.mockResolvedValue({ healthy: false });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.secretsManager).toBe(false);
  });
});
