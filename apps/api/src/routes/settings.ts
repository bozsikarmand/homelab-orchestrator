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
    const updates = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).parse(req.body);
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
    const body = z.object({
      enabled: z.boolean(),
      issuerUrl: z.string().url(),
      clientId: z.string().min(1),
      realm: z.string().min(1).default('homelab'),
    }).parse(req.body);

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
    invalidateAuthModeCache();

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
    invalidateAuthModeCache();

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
    const body = z.object({
      host: z.string().min(1),
      port: z.coerce.string().min(1),
      user: z.string().min(1),
      pass: z.string().min(1),
      from: z.string().min(1),
    }).parse(req.body);

    const configService = getConfigService();

    // 1. Persist in SystemConfig (primary source of truth, no restart needed)
    await configService.setConfig('smtp.host', body.host);
    await configService.setConfig('smtp.port', body.port);
    await configService.setConfig('smtp.user', body.user);
    await configService.setConfig('smtp.from', body.from);
    await configService.setConfig('smtp.pass', body.pass, true); // encrypted

    // Invalidate runtime email cache so new config is picked up immediately
    const { invalidateEmailCache } = await import('../services/email.js');
    invalidateEmailCache();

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
        console.warn('Failed to write SMTP to OpenBao:', baoErr.message);
      }
    }

    // 3. Keep .env in sync for Terraform / container bootstrap fallback
    const { exec } = await import('child_process');
    const { promisify } = await import('util');
    const execAsync = promisify(exec);

    const envPath = '/opt/orchestrator/.env';
    const updateEnv = async (key: string, value: string) => {
      try {
        await execAsync(`grep -q '^${key}=' '${envPath}' && sed -i 's|^${key}=.*|${key}=${value}|' '${envPath}' || echo '${key}=${value}' >> '${envPath}'`);
      } catch {
        // ignore
      }
    };

    await updateEnv('SMTP_HOST', body.host);
    await updateEnv('SMTP_PORT', body.port);
    await updateEnv('SMTP_USER', body.user);
    await updateEnv('SMTP_PASS', body.pass);
    await updateEnv('SMTP_FROM', body.from);

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'system_config',
      details: { keys: ['smtp.host', 'smtp.port', 'smtp.user', 'smtp.from', 'smtp.pass'], openbao: openbaoOk },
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
