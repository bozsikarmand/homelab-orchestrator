import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requirePlatformAdmin } from '../middleware/auth.js';
import { getConfigService } from '../services/config.js';
import { auditRequest } from '../services/audit.js';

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
