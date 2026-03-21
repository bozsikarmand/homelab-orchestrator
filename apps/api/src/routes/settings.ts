import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requirePlatformAdmin } from '../middleware/auth.js';
import { getConfigService } from '../services/config.js';
import { auditRequest } from '../services/audit.js';
import { OpenBaoClient, getOpenBaoClient } from '../services/openbao.js';

export const settingsRouter: Router = Router();

settingsRouter.use(authenticate);

// Get all settings (masked)
settingsRouter.get('/', requirePlatformAdmin, async (_req, res, next) => {
  try {
    const configService = getConfigService();
    const config = await configService.getAllConfig();
    res.json({ settings: config });
  } catch (err) {
    next(err);
  }
});

// Update settings
settingsRouter.put('/', requirePlatformAdmin, async (req, res, next) => {
  try {
    const updates = z.record(z.any()).parse(req.body);
    const configService = getConfigService();

    const sensitiveKeys = ['password', 'secret', 'token', 'key'];

    for (const [key, value] of Object.entries(updates)) {
      const isSensitive = sensitiveKeys.some((s) => key.toLowerCase().includes(s));
      await configService.setConfig(key, value, isSensitive);
    }

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'system_config',
      details: { keys: Object.keys(updates) },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Get setup status (public — needed before auth)
settingsRouter.get('/setup/status', async (_req, res, next) => {
  try {
    const configService = getConfigService();
    const status = await configService.getSetupStatus();
    res.json(status);
  } catch (err) {
    next(err);
  }
});

// --- Secrets backend (OpenBao) ---

// Get secrets backend status
settingsRouter.get('/secrets', requirePlatformAdmin, async (_req, res, next) => {
  try {
    const configService = getConfigService();
    const config = await configService.getConfig<{ url: string; token: string; cfAccessClientId?: string; cfAccessClientSecret?: string }>('secrets.openbao');

    if (!config) {
      res.json({ configured: false, healthy: false, autoDetected: false });
      return;
    }

    const client = new OpenBaoClient(config);
    const health = await client.healthCheck();

    res.json({
      configured: true,
      healthy: health.healthy,
      version: health.version,
      url: config.url,
      error: health.error,
    });
  } catch (err) {
    next(err);
  }
});

// Configure secrets backend
settingsRouter.put('/secrets', requirePlatformAdmin, async (req, res, next) => {
  try {
    const body = z.object({
      url: z.string().url(),
      token: z.string().min(1),
      cfAccessClientId: z.string().optional(),
      cfAccessClientSecret: z.string().optional(),
    }).parse(req.body);

    // Test connection before saving
    const client = new OpenBaoClient(body);
    const health = await client.healthCheck();

    if (!health.healthy) {
      res.status(400).json({
        success: false,
        error: `Cannot connect to OpenBao: ${health.error}`,
      });
      return;
    }

    const configService = getConfigService();
    await configService.setConfig('secrets.openbao', body, true);

    // Also persist CF Access credentials separately so auto-detect can use them
    if (body.cfAccessClientId && body.cfAccessClientSecret) {
      await configService.setConfig('secrets.cfaccess', {
        cfAccessClientId: body.cfAccessClientId,
        cfAccessClientSecret: body.cfAccessClientSecret,
      }, true);
    }

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'system_config',
      details: { keys: ['secrets.openbao'] },
    });

    res.json({ success: true, version: health.version });
  } catch (err) {
    next(err);
  }
});

// Auto-detect OpenBao from deployed service
settingsRouter.post('/secrets/auto-detect', requirePlatformAdmin, async (_req, res, next) => {
  try {
    const client = await getOpenBaoClient();
    if (!client) {
      res.json({ success: false, error: 'No running OpenBao service found' });
      return;
    }

    const health = await client.healthCheck();
    res.json({ success: health.healthy, version: health.version, error: health.error });
  } catch (err) {
    next(err);
  }
});
