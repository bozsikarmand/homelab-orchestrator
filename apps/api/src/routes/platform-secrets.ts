import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requirePlatformAdmin } from '../middleware/auth.js';
import { auditRequest } from '../services/audit.js';
import {
  PLATFORM_SECRET_KEYS,
  listPlatformSecrets,
  rotatePlatformSecret,
  type PlatformSecretKey,
} from '../services/platform-secrets.js';

export const platformSecretsRouter: Router = Router();

platformSecretsRouter.use(authenticate);

// List platform secrets with metadata and masked current values
platformSecretsRouter.get('/', requirePlatformAdmin, async (_req, res, next) => {
  try {
    const secrets = listPlatformSecrets();
    res.json({ secrets });
  } catch (err) {
    next(err);
  }
});

// Rotate a single platform secret
platformSecretsRouter.post(
  '/:key/rotate',
  requirePlatformAdmin,
  async (req, res, next) => {
    try {
      const key = (req.params as Record<string, string>).key as PlatformSecretKey;

      if (!PLATFORM_SECRET_KEYS.includes(key)) {
        res.status(400).json({ error: `Unknown platform secret: ${key}` });
        return;
      }

      const body = z
        .object({
          newValue: z.string().optional(),
        })
        .parse(req.body);

      const result = await rotatePlatformSecret(key, body.newValue);

      await auditRequest(req, {
        action: 'CREDENTIALS_ROTATED',
        resource: 'platform_secret',
        details: { key },
      });

      res.json({ success: true, ...result });
    } catch (err) {
      next(err);
    }
  },
);
