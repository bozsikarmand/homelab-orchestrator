import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { requirePlatformAdmin } from '../middleware/auth.js';
import { getConfigService } from '../services/config.js';
import { CloudflareClient } from '../services/cloudflare.js';
import { auditRequest } from '../services/audit.js';

export const cloudflareRouter: Router = Router();

// All CF routes require platform admin
cloudflareRouter.use(authenticate, requirePlatformAdmin);

/** Get CF client from stored token, or null. */
async function getCfClient(): Promise<CloudflareClient | null> {
  const configService = getConfigService();
  const token = await configService.getConfig<string>('cloudflare.apiToken');
  if (!token) return null;
  return new CloudflareClient(token);
}

// ---------------------------------------------------------------------------
// Connect / Disconnect
// ---------------------------------------------------------------------------

/** Get current CF connection status. */
cloudflareRouter.get('/status', async (_req, res) => {
  try {
    const configService = getConfigService();
    const cfConfig = await configService.getConfig<Record<string, any>>('cloudflare.config');
    if (!cfConfig) {
      return res.json({ connected: false });
    }
    res.json({
      connected: true,
      email: cfConfig.email,
      accountId: cfConfig.accountId,
      accountName: cfConfig.accountName,
      zoneId: cfConfig.zoneId,
      zoneName: cfConfig.zoneName,
      tunnelId: cfConfig.tunnelId,
      tunnelName: cfConfig.tunnelName,
    });
  } catch {
    res.json({ connected: false });
  }
});

/** Connect with API token — verify and store. */
cloudflareRouter.post('/connect', async (req, res) => {
  try {
    const { apiToken } = z.object({ apiToken: z.string().min(1) }).parse(req.body);

    const client = new CloudflareClient(apiToken);
    const user = await client.verify();
    const accounts = await client.listAccounts();

    const configService = getConfigService();
    await configService.setConfig('cloudflare.apiToken', apiToken, true);
    await configService.setConfig('cloudflare.config', {
      email: user.email,
      accountId: accounts[0]?.id,
      accountName: accounts[0]?.name,
    });

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'cloudflare',
      resourceId: 'connection',
      details: { email: user.email },
    });

    res.json({
      connected: true,
      email: user.email,
      accounts,
    });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to connect to Cloudflare' });
  }
});

/** Disconnect — remove stored token and config. */
cloudflareRouter.post('/disconnect', async (req, res) => {
  try {
    const configService = getConfigService();
    await configService.deleteConfig('cloudflare.apiToken');
    await configService.deleteConfig('cloudflare.config');

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'cloudflare',
      resourceId: 'connection',
      details: { action: 'disconnected' },
    });

    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ---------------------------------------------------------------------------
// Zones
// ---------------------------------------------------------------------------

cloudflareRouter.get('/zones', async (_req, res) => {
  try {
    const client = await getCfClient();
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });
    const zones = await client.listZones();
    res.json(zones);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

/** Select a zone — saves to config. */
cloudflareRouter.post('/zones/select', async (req, res) => {
  try {
    const { zoneId, zoneName } = z.object({
      zoneId: z.string().min(1),
      zoneName: z.string().min(1),
    }).parse(req.body);

    const configService = getConfigService();
    const cfConfig = await configService.getConfig<Record<string, any>>('cloudflare.config') || {};
    cfConfig.zoneId = zoneId;
    cfConfig.zoneName = zoneName;
    await configService.setConfig('cloudflare.config', cfConfig);

    res.json({ success: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// ---------------------------------------------------------------------------
// Tunnels
// ---------------------------------------------------------------------------

cloudflareRouter.get('/tunnels', async (_req, res) => {
  try {
    const client = await getCfClient();
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig = await configService.getConfig<Record<string, any>>('cloudflare.config') || {};
    if (!cfConfig.accountId) return res.status(400).json({ error: 'No account selected' });

    const tunnels = await client.listTunnels(cfConfig.accountId);
    res.json(tunnels);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

/** Select a tunnel — saves to config. */
cloudflareRouter.post('/tunnels/select', async (req, res) => {
  try {
    const { tunnelId, tunnelName } = z.object({
      tunnelId: z.string().min(1),
      tunnelName: z.string().min(1),
    }).parse(req.body);

    const configService = getConfigService();
    const cfConfig = await configService.getConfig<Record<string, any>>('cloudflare.config') || {};
    cfConfig.tunnelId = tunnelId;
    cfConfig.tunnelName = tunnelName;
    await configService.setConfig('cloudflare.config', cfConfig);

    res.json({ success: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

/** Get tunnel token for cloudflared. */
cloudflareRouter.get('/tunnels/:tunnelId/token', async (req, res) => {
  try {
    const client = await getCfClient();
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig = await configService.getConfig<Record<string, any>>('cloudflare.config') || {};
    if (!cfConfig.accountId) return res.status(400).json({ error: 'No account selected' });

    const tunnelId = (req.params as Record<string, string>).tunnelId;
    const token = await client.getTunnelToken(cfConfig.accountId, tunnelId);
    res.json({ token });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ---------------------------------------------------------------------------
// DNS Records
// ---------------------------------------------------------------------------

cloudflareRouter.get('/dns', async (_req, res) => {
  try {
    const client = await getCfClient();
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig = await configService.getConfig<Record<string, any>>('cloudflare.config') || {};
    if (!cfConfig.zoneId) return res.status(400).json({ error: 'No zone selected' });

    const records = await client.listDnsRecords(cfConfig.zoneId);
    res.json(records);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

/** Create CNAME record pointing to tunnel. */
cloudflareRouter.post('/dns', async (req, res) => {
  try {
    const client = await getCfClient();
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig = await configService.getConfig<Record<string, any>>('cloudflare.config') || {};
    if (!cfConfig.zoneId || !cfConfig.tunnelId) {
      return res.status(400).json({ error: 'Zone and tunnel must be selected first' });
    }

    const { subdomain } = z.object({ subdomain: z.string().min(1) }).parse(req.body);
    const record = await client.createCnameDnsRecord(
      cfConfig.zoneId,
      `${subdomain}.${cfConfig.zoneName}`,
      cfConfig.tunnelId,
    );

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'cloudflare_dns',
      resourceId: record.id,
      details: { name: record.name, type: record.type },
    });

    res.json(record);
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});
