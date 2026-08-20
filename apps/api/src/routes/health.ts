import { Router, type IRouter } from 'express';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { getSecretsManager } from '../services/secrets-manager.js';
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
    const secretsMgr = await getSecretsManager();
    const setupComplete = await getConfigService().isSetupComplete();
    if (!secretsMgr && !setupComplete) {
      // Secrets manager is not configured yet and setup has not finished; treat as ready
      // so the setup wizard can run.
      checks.secretsManager = true;
    } else if (!secretsMgr) {
      // Setup is complete but the secrets manager is unavailable — the orchestrator cannot
      // retrieve secrets, so it must not be considered ready.
      checks.secretsManager = false;
      logger.error(
        'Readiness check failed (secrets manager): setup is complete but no secrets manager is available'
      );
    } else {
      const health = await secretsMgr.healthCheck();
      checks.secretsManager = health.healthy;
    }
  } catch (err) {
    checks.secretsManager = false;
    logger.error(
      'Readiness check failed (secrets manager):',
      err instanceof Error ? err.message : err
    );
  }

  const healthy = checks.database && checks.redis && checks.secretsManager;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    checks,
    timestamp: new Date().toISOString(),
  });
});

export { router as healthRouter };
