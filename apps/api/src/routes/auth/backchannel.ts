import { sessionRepository } from '../../repositories/session.js';
import { userRepository } from '../../repositories/user.js';
import { logger } from '../../lib/logger.js';
import { Router } from 'express';
import { audit, getAuditContext } from '../../services/audit.js';

export const backchannelRouter: Router = Router();

/**
 * OIDC Back-Channel Logout endpoint.
 *
 * Called by the identity provider (Keycloak) when an admin signs out a user
 * or the user's session is revoked at the IdP. The IdP sends a logout_token
 * JWT containing the session id (sid) claim. We invalidate all local sessions
 * tied to that sid.
 *
 * Spec: https://openid.net/specs/openid-connect-backchannel-1_0.html
 */
backchannelRouter.post('/logout', async (req, res) => {
  try {
    const logoutToken = req.body.logout_token;
    if (!logoutToken || typeof logoutToken !== 'string') {
      return res.status(400).json({ error: 'logout_token required' });
    }

    const { ConfigService } = await import('../../services/config.js');
    const configService = new ConfigService();
    const keycloakConfig = await configService.getConfig('auth.keycloak');
    if (!keycloakConfig) {
      return res.status(400).json({ error: 'Keycloak not configured' });
    }

    const parsed = typeof keycloakConfig === 'string' ? JSON.parse(keycloakConfig) : keycloakConfig;
    if (!parsed.clientId || !parsed.issuerUrl) {
      return res.status(500).json({ error: 'Keycloak configuration incomplete' });
    }

    const { verifyKeycloakToken } = await import('../../utils/jwt.js');
    const payload = await verifyKeycloakToken(logoutToken, parsed.issuerUrl, parsed.clientId);

    // Validate backchannel-logout event claim
    const events = (payload as any).events as Record<string, unknown> | undefined;
    if (!events || !events['http://schemas.openid.net/event/backchannel-logout']) {
      return res
        .status(400)
        .json({ error: 'Invalid logout_token — missing backchannel-logout event' });
    }

    const sid = payload.sid;
    if (!sid) {
      // No sid claim — we cannot target a specific session, but we can
      // invalidate all sessions for the subject as a fallback.
      if (payload.sub) {
        const user = await userRepository.findUnique({ where: { oidcSubject: payload.sub } });
        if (user) {
          const deleted = await sessionRepository.deleteMany({ where: { userId: user.id } });
          await audit(
            { ...getAuditContext(req) },
            {
              action: 'BACKCHANNEL_LOGOUT',
              resource: 'auth',
              resourceId: user.id,
              details: {
                provider: 'keycloak',
                method: 'by-subject',
                sessionsRevoked: deleted.count,
              },
            }
          );
        }
      }
      return res.status(200).json({ status: 'ok' });
    }

    // Delete all sessions with matching oidcSid
    const deleted = await sessionRepository.deleteMany({ where: { oidcSid: sid } });

    await audit(
      { ...getAuditContext(req) },
      {
        action: 'BACKCHANNEL_LOGOUT',
        resource: 'auth',
        details: { provider: 'keycloak', sid, sessionsRevoked: deleted.count },
      }
    );

    res.status(200).json({ status: 'ok' });
  } catch (error) {
    logger.error('Backchannel logout failed:', error);
    res.status(400).json({ error: 'Invalid logout_token' });
  }
});
