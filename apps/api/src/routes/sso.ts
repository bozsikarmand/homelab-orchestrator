import { organizationRepository } from '../repositories/organization.js';
import { logger } from '../lib/logger.js';
import { Router } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import {
  getAuthorizationUrl,
  handleCallback,
  isOidcEnabled,
  clearOidcCache,
} from '../services/oidc.js';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { audit, getAuditContext } from '../services/audit.js';
import { setAuthCookies } from '../utils/cookies.js';

export const ssoRouter: Router = Router();

// Temporary state storage (in production, use Redis)
const pendingStates = new Map<string, { orgId: string; nonce: string; expiresAt: number }>();

// Check if OIDC is enabled for an org (public — used by login page)
ssoRouter.get('/status/:orgSlug', async (req, res) => {
  try {
    const orgSlug = req.params.orgSlug as string;
    const org = await organizationRepository.findUnique({
      where: { slug: orgSlug },
      select: { id: true, name: true, settings: true },
    });

    if (!org) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const enabled = await isOidcEnabled(org.id);
    const settings = org.settings as Record<string, any>;

    res.json({
      orgId: org.id,
      orgName: org.name,
      oidcEnabled: enabled,
      oidcLabel: settings?.oidc?.label || 'Sign in with SSO',
    });
  } catch (error) {
    logger.error('SSO status check failed:', error);
    res.status(500).json({ error: 'Failed to check SSO status' });
  }
});

// Initiate OIDC login
ssoRouter.get('/authorize/:orgId', async (req, res) => {
  try {
    const orgId = req.params.orgId as string;

    const state = crypto.randomBytes(32).toString('hex');
    const nonce = crypto.randomBytes(32).toString('hex');

    // Store state with 10-minute expiry
    pendingStates.set(state, {
      orgId,
      nonce,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    const authUrl = await getAuthorizationUrl(orgId, state, nonce);
    res.redirect(authUrl);
  } catch (error) {
    logger.error('OIDC authorize failed:', error);
    res.status(500).json({ error: 'Failed to initiate SSO login' });
  }
});

// OIDC callback
ssoRouter.get('/callback', async (req, res) => {
  try {
    const state = req.query.state as string;

    if (!state) {
      return res.status(400).json({ error: 'Missing state parameter' });
    }

    const pending = pendingStates.get(state);
    if (!pending) {
      return res.status(400).json({ error: 'Invalid or expired state' });
    }

    if (pending.expiresAt < Date.now()) {
      pendingStates.delete(state);
      return res.status(400).json({ error: 'State expired' });
    }

    pendingStates.delete(state);

    const callbackUrl = new URL(`${req.protocol}://${req.get('host')}${req.originalUrl}`);

    const result = await handleCallback(
      pending.orgId,
      callbackUrl,
      state,
      pending.nonce,
      req.headers['user-agent'],
      req.ip
    );

    await audit(
      {
        userId: result.user.id,
        userEmail: result.user.email,
        orgId: pending.orgId,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
      {
        action: 'LOGIN',
        resource: 'auth',
        resourceId: result.user.id,
        details: { method: 'oidc', isNewUser: result.isNewUser },
      }
    );

    // Set HTTP-only cookies and redirect without exposing tokens in the URL.
    setAuthCookies(res, result.accessToken, result.refreshToken);

    const appUrl = process.env.APP_URL || 'http://localhost:5173';
    res.redirect(`${appUrl}/auth/sso/complete`);
  } catch (error) {
    logger.error('OIDC callback failed:', error);
    const appUrl = process.env.APP_URL || 'http://localhost:5173';
    const errorMsg = error instanceof Error ? error.message : 'SSO login failed';
    res.redirect(`${appUrl}/login?sso_error=${encodeURIComponent(errorMsg)}`);
  }
});

// Configure OIDC for an org (admin only)
ssoRouter.put('/config', authenticate, requireOrg('ADMIN'), async (req, res) => {
  try {
    const schema = z.object({
      orgId: z.string(),
      issuerUrl: z.string().url(),
      clientId: z.string().min(1),
      clientSecret: z.string().min(1),
      redirectUri: z.string().url().optional(),
      scopes: z.array(z.string()).optional(),
      roleMapping: z.record(z.string(), z.string()).optional(),
      label: z.string().optional(),
    });

    const data = schema.parse(req.body);

    const org = await organizationRepository.findUnique({
      where: { id: data.orgId },
      select: { settings: true },
    });

    if (!org) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const settings = (org.settings as Record<string, any>) || {};
    settings.oidc = {
      issuerUrl: data.issuerUrl,
      clientId: data.clientId,
      clientSecret: data.clientSecret,
      redirectUri: data.redirectUri,
      scopes: data.scopes,
      roleMapping: data.roleMapping,
      label: data.label,
    };

    await organizationRepository.update({
      where: { id: data.orgId },
      data: { settings },
    });

    clearOidcCache();

    await audit(getAuditContext(req), {
      action: 'ORG_UPDATED',
      resource: 'organization',
      resourceId: data.orgId,
      details: { field: 'oidc', issuerUrl: data.issuerUrl },
    });

    res.json({ message: 'OIDC configuration updated' });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('Failed to update OIDC config:', error);
    res.status(500).json({ error: 'Failed to update OIDC configuration' });
  }
});

// Remove OIDC config
ssoRouter.delete('/config/:orgId', authenticate, requireOrg('ADMIN'), async (req, res) => {
  try {
    const orgId = req.params.orgId as string;

    const org = await organizationRepository.findUnique({
      where: { id: orgId },
      select: { settings: true },
    });

    if (!org) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const settings = (org.settings as Record<string, any>) || {};
    delete settings.oidc;

    await organizationRepository.update({
      where: { id: orgId },
      data: { settings },
    });

    clearOidcCache();

    res.json({ message: 'OIDC configuration removed' });
  } catch (error) {
    logger.error('Failed to remove OIDC config:', error);
    res.status(500).json({ error: 'Failed to remove OIDC configuration' });
  }
});

// Cleanup expired states periodically
setInterval(() => {
  const now = Date.now();
  for (const [state, data] of pendingStates.entries()) {
    if (data.expiresAt < now) {
      pendingStates.delete(state);
    }
  }
}, 60 * 1000);
