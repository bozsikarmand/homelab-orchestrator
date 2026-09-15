import { logger } from '../lib/logger.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { createApiKey, listApiKeys, deleteApiKey, VALID_SCOPES } from '../services/api-keys.js';
import { audit, getAuditContext } from '../services/audit.js';

export const apiKeysRouter: Router = Router();

// List available scopes
apiKeysRouter.get('/scopes', authenticate, (_req, res) => {
  res.json({ scopes: VALID_SCOPES });
});

// List API keys for an org
apiKeysRouter.get('/:orgId', authenticate, requireOrg('MEMBER'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const keys = await listApiKeys(orgId);
    res.json({ apiKeys: keys });
  } catch (error) {
    logger.error('Failed to list API keys:', error);
    res.status(500).json({ error: 'Failed to list API keys' });
  }
});

// Create API key
apiKeysRouter.post('/:orgId', authenticate, requireOrg('ADMIN'), async (req, res) => {
  try {
    const schema = z.object({
      name: z.string().min(1).max(100),
      scopes: z.array(z.enum(VALID_SCOPES as unknown as [string, ...string[]])).min(1),
      expiresInDays: z.number().int().min(1).max(365).optional(),
    });

    const data = schema.parse(req.body);
    const orgId = (req.params as Record<string, string>).orgId;
    const userId = req.user!.userId;

    const expiresAt = data.expiresInDays
      ? new Date(Date.now() + data.expiresInDays * 24 * 60 * 60 * 1000)
      : undefined;

    const result = await createApiKey(orgId, userId, data.name, data.scopes, expiresAt);

    await audit(getAuditContext(req), {
      action: 'API_KEY_CREATED',
      resource: 'api_key',
      resourceId: result.id,
      details: { name: data.name, scopes: data.scopes },
    });

    res.status(201).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('Failed to create API key:', error);
    res.status(500).json({ error: 'Failed to create API key' });
  }
});

// Delete API key
apiKeysRouter.delete('/:orgId/:keyId', authenticate, requireOrg('ADMIN'), async (req, res) => {
  try {
    const params = req.params as Record<string, string>;
    const keyId = params.keyId;
    const orgId = params.orgId;

    await deleteApiKey(keyId, orgId);

    await audit(getAuditContext(req), {
      action: 'API_KEY_DELETED',
      resource: 'api_key',
      resourceId: keyId,
    });

    res.json({ message: 'API key deleted' });
  } catch (error) {
    logger.error('Failed to delete API key:', error);
    res.status(500).json({ error: 'Failed to delete API key' });
  }
});
