import { logger } from '../lib/logger.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requirePlatformAdmin } from '../middleware/auth.js';
import { AppError } from '../middleware/error.js';
import { getConfigService } from '../services/config.js';
import { auditRequest } from '../services/audit.js';
import { OpenBaoClient } from '../services/openbao.js';
import { getOpenBaoClient } from '../services/openbao-factory.js';
import { updateEnvValue } from '../lib/env-writer.js';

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

// Get a single config value (returns masked for sensitive keys)
settingsRouter.get('/config/:key', requirePlatformAdmin, async (req, res, next) => {
  try {
    const key = (req.params as Record<string, string>).key;
    const configService = getConfigService();
    const value = await configService.getConfig(key);
    // Don't return actual sensitive values — just whether it's set
    const sensitiveKeys = ['password', 'secret', 'token', 'key'];
    const isSensitive = sensitiveKeys.some((s) => key.toLowerCase().includes(s));
    res.json({ value: value != null ? (isSensitive ? '***configured***' : value) : null });
  } catch (err) {
    next(err);
  }
});

// Update settings
settingsRouter.put('/', requirePlatformAdmin, async (req, res, next) => {
  try {
    const updates = z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .parse(req.body);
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
    const config = await configService.getConfig<{
      url: string;
      token: string;
      cfAccessClientId?: string;
      cfAccessClientSecret?: string;
    }>('secrets.openbao');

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
    const body = z
      .object({
        url: z.string().url(),
        token: z.string().min(1),
        cfAccessClientId: z.string().optional(),
        cfAccessClientSecret: z.string().optional(),
      })
      .parse(req.body);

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
      await configService.setConfig(
        'secrets.cfaccess',
        {
          cfAccessClientId: body.cfAccessClientId,
          cfAccessClientSecret: body.cfAccessClientSecret,
        },
        true
      );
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

// --- Keycloak authentication backend ---

// Get Keycloak config status
settingsRouter.get('/auth', requirePlatformAdmin, async (_req, res, next) => {
  try {
    const configService = getConfigService();
    const config = await configService.getConfig<{
      enabled: boolean;
      issuerUrl: string;
      clientId: string;
      realm: string;
    }>('auth.keycloak');

    if (!config) {
      res.json({ configured: false, enabled: false, mode: 'bootstrap' });
      return;
    }

    res.json({
      configured: true,
      enabled: config.enabled,
      mode: config.enabled ? 'keycloak' : 'bootstrap',
      issuerUrl: config.issuerUrl,
      clientId: config.clientId,
      realm: config.realm,
    });
  } catch (err) {
    next(err);
  }
});

// Configure Keycloak
settingsRouter.put('/auth', requirePlatformAdmin, async (req, res, next) => {
  try {
    const body = z
      .object({
        enabled: z.boolean(),
        issuerUrl: z.string().url(),
        clientId: z.string().min(1),
        realm: z.string().min(1).default('homelab'),
      })
      .parse(req.body);

    // Test connection — fetch OIDC discovery
    try {
      const wellKnown = `${body.issuerUrl.replace(/\/$/, '')}/.well-known/openid-configuration`;
      const discoveryRes = await fetch(wellKnown);
      if (!discoveryRes.ok) {
        res.status(400).json({
          success: false,
          error: `Cannot reach Keycloak OIDC discovery: ${discoveryRes.status}`,
        });
        return;
      }
    } catch (err: any) {
      res.status(400).json({
        success: false,
        error: `Cannot connect to Keycloak: ${err.message}`,
      });
      return;
    }

    const configService = getConfigService();
    await configService.setConfig('auth.keycloak', body, true);

    // Invalidate auth mode cache
    const { invalidateAuthModeCache } = await import('../middleware/auth.js');
    await invalidateAuthModeCache();

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'system_config',
      details: { keys: ['auth.keycloak'], enabled: body.enabled },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Disable Keycloak (revert to bootstrap mode)
settingsRouter.delete('/auth', requirePlatformAdmin, async (req, res, next) => {
  try {
    const configService = getConfigService();
    await configService.deleteConfig('auth.keycloak');

    const { invalidateAuthModeCache } = await import('../middleware/auth.js');
    await invalidateAuthModeCache();

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'system_config',
      details: { keys: ['auth.keycloak'], enabled: false },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// --- SMTP settings ---

// Get SMTP config (reads from SystemConfig, falls back to env)
settingsRouter.get('/smtp', requirePlatformAdmin, async (_req, res, next) => {
  try {
    const configService = getConfigService();
    const host = await configService.getConfig<string>('smtp.host');

    if (host) {
      const port = await configService.getConfig<string>('smtp.port');
      const user = await configService.getConfig<string>('smtp.user');
      const from = await configService.getConfig<string>('smtp.from');
      const pass = await configService.getConfig<string>('smtp.pass');
      res.json({
        configured: true,
        host,
        port: port || '587',
        user: user || '',
        from: from || '',
        pass: pass ? '***configured***' : '',
      });
      return;
    }

    // Fallback to env vars
    res.json({
      configured: !!(process.env.SMTP_HOST && process.env.SMTP_PASS),
      host: process.env.SMTP_HOST || '',
      port: process.env.SMTP_PORT || '587',
      user: process.env.SMTP_USER || '',
      from: process.env.SMTP_FROM || '',
      pass: process.env.SMTP_PASS ? '***configured***' : '',
    });
  } catch (err) {
    next(err);
  }
});

// Update SMTP config — stores in SystemConfig (encrypted) and OpenBao (optional)
settingsRouter.put('/smtp', requirePlatformAdmin, async (req, res, next) => {
  try {
    const body = z
      .object({
        host: z.string().min(1),
        port: z.coerce.string().min(1),
        user: z.string().min(1),
        pass: z.string().min(1),
        from: z.string().min(1),
      })
      .parse(req.body);

    const configService = getConfigService();

    // 1. Persist in SystemConfig (primary source of truth, no restart needed)
    await configService.setConfig('smtp.host', body.host);
    await configService.setConfig('smtp.port', body.port);
    await configService.setConfig('smtp.user', body.user);
    await configService.setConfig('smtp.from', body.from);
    await configService.setConfig('smtp.pass', body.pass, true); // encrypted

    // Invalidate runtime email cache so new config is picked up immediately
    const { invalidateEmailCache } = await import('../services/email.js');
    await invalidateEmailCache();

    // 2. Store in OpenBao (optional, for external consumers)
    const client = await getOpenBaoClient();
    let openbaoOk = false;
    if (client) {
      try {
        await client.request('secret/data/nexus/smtp/resend', {
          method: 'POST',
          body: {
            data: {
              api_key: body.pass,
              host: body.host,
              port: body.port,
              user: body.user,
              from: body.from,
            },
          },
        });
        openbaoOk = true;
      } catch (baoErr: any) {
        logger.warn('Failed to write SMTP to OpenBao:', baoErr.message);
      }
    }

    // 3. Best-effort: keep .env in sync for Terraform / container bootstrap fallback.
    // If the .env mount is read-only (hardened deployments), the SystemConfig values
    // remain the source of truth and the application will use them at runtime.
    try {
      updateEnvValue('SMTP_HOST', body.host);
      updateEnvValue('SMTP_PORT', body.port);
      updateEnvValue('SMTP_USER', body.user);
      updateEnvValue('SMTP_PASS', body.pass);
      updateEnvValue('SMTP_FROM', body.from);
    } catch (envErr: any) {
      if (envErr.code === 'EACCES' || envErr.code === 'EROFS') {
        logger.warn('SMTP settings saved to SystemConfig, but .env is read-only:', envErr.message);
      } else {
        throw envErr;
      }
    }

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'system_config',
      details: {
        keys: ['smtp.host', 'smtp.port', 'smtp.user', 'smtp.from', 'smtp.pass'],
        openbao: openbaoOk,
      },
    });

    res.json({ success: true, openbao: openbaoOk, restartRequired: false });
  } catch (err) {
    next(err);
  }
});

// Restart API container (Podman will auto-restart due to restart: unless-stopped)
settingsRouter.post('/restart-api', requirePlatformAdmin, async (req, res) => {
  await auditRequest(req, {
    action: 'CONFIG_UPDATED',
    resource: 'system_config',
    details: { action: 'restart-api' },
  });
  res.json({ success: true, message: 'API container restarting...' });
  // Give the response time to flush before exiting
  setTimeout(() => process.exit(0), 500);
});

// --- Notification channels (Discord / Slack / Telegram / ntfy) ---

const NOTIFICATIONS_KEY = 'monitoring.notifications';
const MASKED = '***configured***';

interface NotificationsConfig {
  discordWebhookUrl?: string;
  slackWebhookUrl?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
  ntfyUrl?: string;
  ntfyTopic?: string;
  ntfyToken?: string;
  webhookUrl?: string;
}

settingsRouter.get('/notifications', requirePlatformAdmin, async (_req, res, next) => {
  try {
    const configService = getConfigService();
    const cfg = await configService.getConfig<NotificationsConfig>(NOTIFICATIONS_KEY);

    res.json({
      configured: !!cfg,
      // Secret-bearing fields are masked, like the SMTP password
      discordWebhookUrl: cfg?.discordWebhookUrl ? MASKED : '',
      slackWebhookUrl: cfg?.slackWebhookUrl ? MASKED : '',
      telegramBotToken: cfg?.telegramBotToken ? MASKED : '',
      telegramChatId: cfg?.telegramChatId || '',
      ntfyUrl: cfg?.ntfyUrl || '',
      ntfyTopic: cfg?.ntfyTopic || '',
      ntfyToken: cfg?.ntfyToken ? MASKED : '',
      webhookUrl: cfg?.webhookUrl ? MASKED : '',
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.put('/notifications', requirePlatformAdmin, async (req, res, next) => {
  try {
    const body = z
      .object({
        discordWebhookUrl: z.string().optional().default(''),
        slackWebhookUrl: z.string().optional().default(''),
        telegramBotToken: z.string().optional().default(''),
        telegramChatId: z.string().optional().default(''),
        ntfyUrl: z.string().optional().default(''),
        ntfyTopic: z.string().optional().default(''),
        ntfyToken: z.string().optional().default(''),
        webhookUrl: z.string().optional().default(''),
      })
      .parse(req.body);

    const configService = getConfigService();
    const existing = (await configService.getConfig<NotificationsConfig>(NOTIFICATIONS_KEY)) ?? {};

    // Masked fields keep their stored value; empty string clears
    const next: NotificationsConfig = {
      discordWebhookUrl:
        body.discordWebhookUrl === MASKED
          ? existing.discordWebhookUrl
          : body.discordWebhookUrl || undefined,
      slackWebhookUrl:
        body.slackWebhookUrl === MASKED
          ? existing.slackWebhookUrl
          : body.slackWebhookUrl || undefined,
      telegramBotToken:
        body.telegramBotToken === MASKED
          ? existing.telegramBotToken
          : body.telegramBotToken || undefined,
      telegramChatId: body.telegramChatId || undefined,
      ntfyUrl: body.ntfyUrl || undefined,
      ntfyTopic: body.ntfyTopic || undefined,
      ntfyToken: body.ntfyToken === MASKED ? existing.ntfyToken : body.ntfyToken || undefined,
      webhookUrl: body.webhookUrl === MASKED ? existing.webhookUrl : body.webhookUrl || undefined,
    };

    await configService.setConfig(NOTIFICATIONS_KEY, next, true); // encrypted

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'system_config',
      details: { keys: [NOTIFICATIONS_KEY] },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Generic alert webhooks (JSON POST to custom URLs)
const WEBHOOKS_KEY = 'monitoring.webhooks';

settingsRouter.get('/notifications/webhooks', requirePlatformAdmin, async (_req, res, next) => {
  try {
    const configService = getConfigService();
    const webhooks =
      (await configService.getConfig<Array<{ url: string; secret?: string }>>(WEBHOOKS_KEY)) ?? [];
    res.json({ webhooks: webhooks.map((w) => ({ url: w.url, secret: w.secret ? MASKED : '' })) });
  } catch (err) {
    next(err);
  }
});

settingsRouter.put('/notifications/webhooks', requirePlatformAdmin, async (req, res, next) => {
  try {
    const body = z
      .object({
        webhooks: z.array(
          z.object({
            url: z.string().url(),
            secret: z.string().optional(),
          })
        ),
      })
      .parse(req.body);

    const configService = getConfigService();
    const existing =
      (await configService.getConfig<Array<{ url: string; secret?: string }>>(WEBHOOKS_KEY)) ?? [];

    const next = body.webhooks.map((w, i) => ({
      url: w.url,
      secret: w.secret === MASKED ? existing[i]?.secret : w.secret,
    }));

    await configService.setConfig(WEBHOOKS_KEY, next, true);

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'system_config',
      details: { keys: [WEBHOOKS_KEY] },
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Send a test notification through a single channel
settingsRouter.post('/notifications/test', requirePlatformAdmin, async (req, res, next) => {
  try {
    const { channel } = z
      .object({
        channel: z.enum(['discord', 'slack', 'telegram', 'ntfy', 'webhook']),
      })
      .parse(req.body);

    const testAlert = {
      id: 'test',
      ruleId: 'test',
      severity: 'INFO',
      title: 'Test notification',
      message: 'This is a test alert from Homelab Orchestrator.',
      status: 'FIRING',
      firedAt: new Date(),
      resolvedAt: null,
      metadata: null,
    } as any;

    // Reuse the notifier's channel dispatch via a synthetic one-channel rule
    const { notifyAlert } = await import('../services/alert-notifier.js');
    await notifyAlert(testAlert, { channels: [channel] } as any);

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});
