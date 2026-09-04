import { orgMemberRepository } from '../../repositories/orgMember.js';
import { sessionRepository } from '../../repositories/session.js';
import { userRepository } from '../../repositories/user.js';
import { userDashboardWidgetRepository } from '../../repositories/userDashboardWidget.js';
import { userNotificationPreferenceRepository } from '../../repositories/userNotificationPreference.js';
import { logger } from '../../lib/logger.js';
import { Router } from 'express';
import {
  generateAccessToken,
  generateRefreshToken,
  getRefreshTokenExpiry,
  hashRefreshToken,
} from '../../utils/jwt.js';
import { authenticate } from '../../middleware/auth.js';
import { audit, getAuditContext } from '../../services/audit.js';
import { setAuthCookies, clearAuthCookies } from '../../utils/cookies.js';

export const sessionRouter: Router = Router();

// Get current auth mode (public — needed by frontend to decide login flow)
sessionRouter.get('/mode', async (_req, res) => {
  try {
    const { ConfigService } = await import('../../services/config.js');
    const configService = new ConfigService();
    const keycloakConfig = await configService.getConfig('auth.keycloak');

    if (keycloakConfig) {
      const parsed =
        typeof keycloakConfig === 'string' ? JSON.parse(keycloakConfig) : keycloakConfig;
      if (parsed.enabled && parsed.issuerUrl && parsed.clientId) {
        return res.json({
          mode: 'keycloak',
          issuerUrl: parsed.issuerUrl,
          clientId: parsed.clientId,
          realm: parsed.realm || 'homelab',
        });
      }
    }

    res.json({ mode: 'bootstrap' });
  } catch {
    res.json({ mode: 'bootstrap' });
  }
});

// Refresh token
sessionRouter.post('/refresh', async (req, res) => {
  try {
    // Read refresh token from body (legacy) or cookie (httpOnly)
    const refreshToken = req.body.refreshToken || req.cookies?.refreshToken;
    if (!refreshToken) {
      return res.status(400).json({ error: 'Refresh token required' });
    }

    const session = await sessionRepository.findUnique({
      where: { refreshToken: hashRefreshToken(refreshToken) },
      include: {
        user: {
          include: {
            orgMemberships: {
              include: { org: { select: { id: true, name: true, slug: true } } },
            },
          },
        },
      },
    });

    if (!session) {
      return res.status(401).json({ error: 'Invalid refresh token' });
    }

    if (session.expiresAt < new Date()) {
      await sessionRepository.delete({ where: { id: session.id } });
      return res.status(401).json({ error: 'Refresh token expired' });
    }

    if (!session.user.isActive) {
      return res.status(401).json({ error: 'Account is disabled' });
    }

    const defaultOrg = session.user.orgMemberships[0];

    // A persisted session only exists for logins that completed (or never
    // needed) MFA — pre-MFA logins are not given a session. Older sessions
    // created by the buggy login path carry mfaVerified:false; normalize to
    // true so refresh does not re-issue a locked-out token.
    const accessToken = generateAccessToken({
      userId: session.user.id,
      email: session.user.email,
      orgId: defaultOrg?.org.id,
      orgRole: defaultOrg?.role,
      mfaVerified: true,
    });

    const newRefreshToken = generateRefreshToken();
    await sessionRepository.update({
      where: { id: session.id },
      data: {
        refreshToken: hashRefreshToken(newRefreshToken),
        expiresAt: getRefreshTokenExpiry(),
      },
    });

    setAuthCookies(res, accessToken, newRefreshToken);
    res.json({ accessToken, refreshToken: newRefreshToken });
  } catch (error) {
    logger.error('Token refresh failed:', error);
    res.status(500).json({ error: 'Token refresh failed' });
  }
});

// Logout
sessionRouter.post('/logout', authenticate, async (req, res) => {
  try {
    const refreshToken = req.body.refreshToken || req.cookies?.refreshToken;

    if (refreshToken) {
      await sessionRepository.deleteMany({
        where: { refreshToken: hashRefreshToken(refreshToken), userId: req.user!.userId },
      });
    } else {
      await sessionRepository.deleteMany({
        where: { userId: req.user!.userId },
      });
    }

    await audit(getAuditContext(req), {
      action: 'LOGOUT',
      resource: 'auth',
      resourceId: req.user!.userId,
    });

    clearAuthCookies(res);
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    logger.error('Logout failed:', error);
    res.status(500).json({ error: 'Logout failed' });
  }
});

// List current user's sessions
sessionRouter.get('/sessions', authenticate, async (req, res) => {
  try {
    const sessions = await sessionRepository.findMany({
      where: { userId: req.user!.userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, userAgent: true, ipAddress: true, createdAt: true, expiresAt: true },
    });

    res.json({ sessions });
  } catch (error) {
    logger.error('Failed to list sessions:', error);
    res.status(500).json({ error: 'Failed to list sessions' });
  }
});

// Revoke a session (must belong to current user)
sessionRouter.delete('/sessions/:id', authenticate, async (req, res) => {
  try {
    const session = await sessionRepository.findFirst({
      where: { id: req.params.id as string, userId: req.user!.userId },
    });

    if (!session) {
      return res.status(404).json({ error: 'Session not found' });
    }

    await sessionRepository.delete({ where: { id: session.id } });

    await audit(getAuditContext(req), {
      action: 'LOGOUT',
      resource: 'auth',
      resourceId: req.user!.userId,
      details: { sessionId: session.id },
    });

    res.json({ success: true });
  } catch (error) {
    logger.error('Failed to revoke session:', error);
    res.status(500).json({ error: 'Failed to revoke session' });
  }
});

// Get current user
sessionRouter.get('/me', authenticate, async (req, res) => {
  try {
    const user = await userRepository.findUnique({
      where: { id: req.user!.userId },
      select: {
        id: true,
        email: true,
        name: true,
        isPlatformAdmin: true,
        createdAt: true,
        orgMemberships: {
          include: { org: { select: { id: true, name: true, slug: true, requireMfa: true } } },
        },
        mfaMethods: { where: { verified: true }, select: { id: true } },
      },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({
      ...user,
      mfaEnrolled: user.mfaMethods.length > 0,
      orgs: user.orgMemberships.map((m) => ({
        id: m.org.id,
        name: m.org.name,
        slug: m.org.slug,
        role: m.role,
        requireMfa: m.org.requireMfa,
      })),
    });
  } catch (error) {
    logger.error('Failed to get user:', error);
    res.status(500).json({ error: 'Failed to get user' });
  }
});

// Get current user's notification preferences
sessionRouter.get('/me/notifications', authenticate, async (req, res) => {
  try {
    const prefs = await userNotificationPreferenceRepository.findUnique({
      where: { userId: req.user!.userId },
    });

    res.json({
      email: prefs?.email ?? true,
      discord: prefs?.discord ?? '',
      slack: prefs?.slack ?? '',
      telegram: prefs?.telegram ?? '',
      ntfy: prefs?.ntfy ?? '',
      onJobSuccess: prefs?.onJobSuccess ?? false,
      onJobFailure: prefs?.onJobFailure ?? true,
    });
  } catch (error) {
    logger.error('Failed to get notification preferences:', error);
    res.status(500).json({ error: 'Failed to get notification preferences' });
  }
});

// Update current user's notification preferences
sessionRouter.put('/me/notifications', authenticate, async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;

    const data = {
      email: typeof body.email === 'boolean' ? body.email : true,
      discord: typeof body.discord === 'string' ? body.discord || null : null,
      slack: typeof body.slack === 'string' ? body.slack || null : null,
      telegram: typeof body.telegram === 'string' ? body.telegram || null : null,
      ntfy: typeof body.ntfy === 'string' ? body.ntfy || null : null,
      onJobSuccess: typeof body.onJobSuccess === 'boolean' ? body.onJobSuccess : false,
      onJobFailure: typeof body.onJobFailure === 'boolean' ? body.onJobFailure : true,
    };

    const prefs = await userNotificationPreferenceRepository.upsert({
      where: { userId: req.user!.userId },
      create: { userId: req.user!.userId, ...data },
      update: data,
    });

    res.json(prefs);
  } catch (error) {
    logger.error('Failed to update notification preferences:', error);
    res.status(500).json({ error: 'Failed to update notification preferences' });
  }
});

// Switch org context
sessionRouter.post('/switch-org', authenticate, async (req, res) => {
  try {
    const { orgId } = req.body;
    if (!orgId) {
      return res.status(400).json({ error: 'orgId is required' });
    }

    const member = await orgMemberRepository.findUnique({
      where: { orgId_userId: { orgId, userId: req.user!.userId } },
      include: { org: { select: { id: true, name: true, slug: true } } },
    });

    if (!member) {
      return res.status(403).json({ error: 'Not a member of this organization' });
    }

    const accessToken = generateAccessToken({
      userId: req.user!.userId,
      email: req.user!.email,
      orgId: member.org.id,
      orgRole: member.role,
      mfaVerified: req.user!.mfaVerified,
    });

    // Set access token cookie (refresh token stays the same)
    res.cookie('accessToken', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: 15 * 60 * 1000,
      path: '/',
    });
    res.json({
      accessToken,
      currentOrg: {
        id: member.org.id,
        name: member.org.name,
        slug: member.org.slug,
        role: member.role,
      },
    });
  } catch (error) {
    logger.error('Org switch failed:', error);
    res.status(500).json({ error: 'Failed to switch organization' });
  }
});

const DEFAULT_WIDGETS = [
  { type: 'servers', visible: true, sortOrder: 0 },
  { type: 'services', visible: true, sortOrder: 1 },
  { type: 'resources', visible: true, sortOrder: 2 },
  { type: 'costs', visible: true, sortOrder: 3 },
  { type: 'activity', visible: true, sortOrder: 4 },
  { type: 'jobs', visible: true, sortOrder: 5 },
];

// Get current user's dashboard widget preferences
sessionRouter.get('/me/dashboard-widgets', authenticate, async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    let widgets = await userDashboardWidgetRepository.findMany({
      where: { userId },
      orderBy: { sortOrder: 'asc' },
    });
    if (widgets.length === 0) {
      await userDashboardWidgetRepository.createMany({
        data: DEFAULT_WIDGETS.map((w) => ({ ...w, userId })),
      });
      widgets = await userDashboardWidgetRepository.findMany({
        where: { userId },
        orderBy: { sortOrder: 'asc' },
      });
    }
    res.json({ widgets });
  } catch (err) {
    next(err);
  }
});

// Update dashboard widget preferences
sessionRouter.put('/me/dashboard-widgets', authenticate, async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const body = req.body as {
      widgets: Array<{ type: string; visible: boolean; sortOrder: number }>;
    };
    for (const w of body.widgets) {
      await userDashboardWidgetRepository.upsert({
        where: { userId_type: { userId, type: w.type } },
        create: { userId, type: w.type, visible: w.visible, sortOrder: w.sortOrder },
        update: { visible: w.visible, sortOrder: w.sortOrder },
      });
    }
    const widgets = await userDashboardWidgetRepository.findMany({
      where: { userId },
      orderBy: { sortOrder: 'asc' },
    });
    res.json({ widgets });
  } catch (err) {
    next(err);
  }
});
