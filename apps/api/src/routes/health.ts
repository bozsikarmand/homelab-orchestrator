import { Router, type IRouter } from 'express';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { getOpenBaoClient } from '../services/openbao.js';
import { getConfigService } from '../services/config.js';
import { logger } from '../lib/logger.js';

const router: IRouter = Router();

router.get('/live', (_req, res) => {
  // F-P6-001: keep the public liveness endpoint minimal. Detailed request
  // metrics are available via /metrics (authenticated) for operators.
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

router.get('/ready', async (_req, res) => {
  const checks: Record<string, boolean> = {};
  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.database = true;
  } catch (err) {
    checks.database = false;
    logger.error('Readiness check failed (database):', err instanceof Error ? err.message : err);
  }

  try {
    await redis.ping();
    checks.redis = true;
  } catch (err) {
    checks.redis = false;
    logger.error('Readiness check failed (redis):', err instanceof Error ? err.message : err);
  }

  try {
    const openBaoClient = await getOpenBaoClient();
    const setupComplete = await getConfigService().isSetupComplete();
    if (!openBaoClient && !setupComplete) {
      // OpenBao is not configured yet and setup has not finished; treat as ready
      // so the setup wizard can run.
      checks.openbao = true;
    } else if (!openBaoClient) {
      // Setup is complete but OpenBao is unavailable — the orchestrator cannot
      // decrypt secrets, so it must not be considered ready.
      checks.openbao = false;
      logger.error('Readiness check failed (openbao): setup is complete but OpenBao client is not available');
    } else {
      const health = await openBaoClient.healthCheck();
      checks.openbao = health.healthy;
    }
  } catch (err) {
    checks.openbao = false;
    logger.error('Readiness check failed (openbao):', err instanceof Error ? err.message : err);
  }

  const healthy = checks.database && checks.redis && checks.openbao;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    checks,
    timestamp: new Date().toISOString(),
  });
});

export { router as healthRouter };
