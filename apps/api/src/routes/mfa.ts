import { logger } from '../lib/logger.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import {
  enrollTotp,
  verifyEnrollment,
  listMfaMethods,
  removeMfaMethod,
  validateTotp,
} from '../services/mfa.js';
import { audit, getAuditContext } from '../services/audit.js';

export const mfaRouter: Router = Router();

// List user's MFA methods
mfaRouter.get('/', authenticate, async (req, res) => {
  try {
    const methods = await listMfaMethods(req.user!.userId);
    res.json({ methods });
  } catch (error) {
    logger.error('Failed to list MFA methods:', error);
    res.status(500).json({ error: 'Failed to list MFA methods' });
  }
});

// Enroll TOTP
mfaRouter.post('/totp/enroll', authenticate, async (req, res) => {
  try {
    const { name } = req.body;
    const result = await enrollTotp(req.user!.userId, name);
    res.json(result);
  } catch (error) {
    logger.error('TOTP enrollment failed:', error);
    res.status(500).json({ error: 'TOTP enrollment failed' });
  }
});

// Verify TOTP enrollment
mfaRouter.post('/totp/verify', authenticate, async (req, res) => {
  try {
    const schema = z.object({
      methodId: z.string(),
      code: z.string().length(6),
    });

    const { methodId, code } = schema.parse(req.body);
    const valid = await verifyEnrollment(methodId, req.user!.userId, code);

    if (!valid) {
      return res.status(400).json({ error: 'Invalid code' });
    }

    await audit(getAuditContext(req), {
      action: 'MFA_ENROLLED',
      resource: 'mfa',
      resourceId: methodId,
      details: { type: 'TOTP' },
    });

    res.json({ verified: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('TOTP verification failed:', error);
    res.status(500).json({ error: 'TOTP verification failed' });
  }
});

// Validate TOTP code (for login MFA step)
mfaRouter.post('/totp/validate', authenticate, async (req, res) => {
  try {
    const schema = z.object({
      code: z.string().length(6),
    });

    const { code } = schema.parse(req.body);
    const valid = await validateTotp(req.user!.userId, code);

    if (!valid) {
      return res.status(400).json({ error: 'Invalid TOTP code' });
    }

    res.json({ valid: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('TOTP validation failed:', error);
    res.status(500).json({ error: 'TOTP validation failed' });
  }
});

// Remove MFA method
mfaRouter.delete('/:methodId', authenticate, async (req, res) => {
  try {
    const methodId = req.params.methodId as string;
    await removeMfaMethod(methodId, req.user!.userId);

    await audit(getAuditContext(req), {
      action: 'MFA_REMOVED',
      resource: 'mfa',
      resourceId: methodId,
    });

    res.json({ message: 'MFA method removed' });
  } catch (error) {
    logger.error('Failed to remove MFA method:', error);
    res.status(500).json({ error: 'Failed to remove MFA method' });
  }
});
