import { Router } from 'express';
import { getOpenBaoClient } from '../services/openbao.js';
import { getConfigService } from '../services/config.js';
import { AppError } from '../middleware/error.js';

export const openbaoProxyRouter: Router = Router();

const SCRIPT_TOKEN = process.env.SCRIPT_API_TOKEN;

function requireScriptToken(req: any, _res: any, next: any) {
  const token = req.headers['x-script-token'];
  if (!SCRIPT_TOKEN || token !== SCRIPT_TOKEN) {
    return next(new AppError(401, 'Invalid or missing script token', 'UNAUTHORIZED'));
  }
  next();
}

openbaoProxyRouter.use(requireScriptToken);

/**
 * Write a KV secret to OpenBao via the orchestrator's configured client.
 * Body: { path: string, data: Record<string, string> }
 */
openbaoProxyRouter.post('/kv', async (req, res, next) => {
  try {
    const client = await getOpenBaoClient();
    if (!client) {
      res.status(503).json({ error: 'OpenBao not configured' });
      return;
    }

    const { path, data } = req.body;
    if (!path || typeof path !== 'string') {
      res.status(400).json({ error: 'path is required' });
      return;
    }
    if (!data || typeof data !== 'object') {
      res.status(400).json({ error: 'data is required' });
      return;
    }

    await client.request(`secret/data/${path}`, { method: 'POST', body: { data } });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Read a KV secret from OpenBao via the orchestrator's configured client.
 * Query param: ?path=nexus/smtp/resend
 */
openbaoProxyRouter.get('/kv', async (req, res, next) => {
  try {
    const client = await getOpenBaoClient();
    if (!client) {
      res.status(503).json({ error: 'OpenBao not configured' });
      return;
    }

    const path = req.query.path as string;
    if (!path) {
      res.status(400).json({ error: 'path query param is required' });
      return;
    }

    const result = await client.requestOptional<{ data: { data: Record<string, string> } }>(
      `secret/data/${path}`,
    );

    if (!result) {
      res.status(404).json({ error: 'Secret not found' });
      return;
    }

    res.json({ success: true, data: result.data.data });
  } catch (err) {
    next(err);
  }
});

/**
 * Configure SMTP settings — stores in SystemConfig (primary) and OpenBao (optional).
 * Also keeps .env in sync for Terraform / container bootstrap fallback.
 * Body: { host, port, user, pass, from }
 */
openbaoProxyRouter.post('/smtp', async (req, res, next) => {
  try {
    const { host, port, user, pass, from } = req.body;
    if (!host || !port || !user || !pass || !from) {
      res.status(400).json({ error: 'host, port, user, pass, from are required' });
      return;
    }

    const configService = getConfigService();

    // 1. Persist in SystemConfig (primary source of truth, no restart needed)
    await configService.setConfig('smtp.host', host);
    await configService.setConfig('smtp.port', port);
    await configService.setConfig('smtp.user', user);
    await configService.setConfig('smtp.from', from);
    await configService.setConfig('smtp.pass', pass, true); // encrypted

    // Invalidate runtime email cache so new config is picked up immediately
    const { invalidateEmailCache } = await import('../services/email.js');
    invalidateEmailCache();

    // 2. Store in OpenBao (optional)
    const client = await getOpenBaoClient();
    let openbaoOk = false;
    if (client) {
      try {
        await client.request('secret/data/nexus/smtp/resend', {
          method: 'POST',
          body: {
            data: {
              api_key: pass,
              host,
              port,
              user,
              from,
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

    await updateEnv('SMTP_HOST', host);
    await updateEnv('SMTP_PORT', port);
    await updateEnv('SMTP_USER', user);
    await updateEnv('SMTP_PASS', pass);
    await updateEnv('SMTP_FROM', from);

    res.json({ success: true, openbao: openbaoOk, restartRequired: false });
  } catch (err) {
    next(err);
  }
});
