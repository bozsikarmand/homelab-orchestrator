import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { requireCurrentOrg } from '../middleware/rbac.js';
import { getConfigService } from '../services/config.js';
import {
  CloudflareClient,
  type CloudflareConfig,
  getCloudflareConfigKey,
  getCloudflareTokenKey,
} from '../services/cloudflare.js';
import { auditRequest } from '../services/audit.js';

export const cloudflareRouter: Router = Router();

// All CF routes require an org admin in the caller's active organization.
cloudflareRouter.use(authenticate, requireCurrentOrg('ADMIN'));

/** Get CF client from stored token for the given org, or null. */
async function getCfClientForOrg(orgId: string): Promise<CloudflareClient | null> {
  const configService = getConfigService();
  const token = await configService.getConfig<string>(getCloudflareTokenKey(orgId));
  if (!token) return null;
  return new CloudflareClient(token);
}

function requireOrgId(req: Request, res: Response): string | null {
  const orgId = req.user?.orgId;
  if (!orgId) {
    res.status(400).json({ error: 'No organization context' });
    return null;
  }
  return orgId;
}

// ---------------------------------------------------------------------------
// Connect / Disconnect
// ---------------------------------------------------------------------------

/** Get current CF connection status. */
cloudflareRouter.get('/status', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const configService = getConfigService();
    const cfConfig = await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId));
    if (!cfConfig) {
      return res.json({ connected: false });
    }
    res.json({
      connected: true,
      accountId: cfConfig.accountId,
      accountName: cfConfig.accountName,
      zoneId: cfConfig.zoneId,
      zoneName: cfConfig.zoneName,
      tunnelId: cfConfig.tunnelId,
      tunnelName: cfConfig.tunnelName,
      accessClientId: cfConfig.accessClientId,
    });
  } catch {
    res.json({ connected: false });
  }
});

/** Connect with API token — verify and store. */
cloudflareRouter.post('/connect', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const { apiToken } = z.object({ apiToken: z.string().min(1) }).parse(req.body);

    const client = new CloudflareClient(apiToken);
    await client.verify();

    const configService = getConfigService();
    await configService.setConfig(getCloudflareTokenKey(orgId), apiToken, true);

    const cfConfig: CloudflareConfig = {};

    // All subsequent calls are best-effort — token may not have all permissions
    let accounts: Array<{ id: string; name: string }> = [];
    try {
      accounts = await client.listAccounts();
      if (accounts[0]) {
        cfConfig.accountId = accounts[0].id;
        cfConfig.accountName = accounts[0].name;
      }
    } catch {
      /* no Account permission */
    }

    try {
      const zones = await client.listZones();
      if (zones.length === 1) {
        cfConfig.zoneId = zones[0].id;
        cfConfig.zoneName = zones[0].name;
      } else if (zones.length > 1) {
        const domain = process.env.TRAEFIK_DOMAIN || '';
        const match = domain ? zones.find((z) => z.name === domain) : null;
        if (match) {
          cfConfig.zoneId = match.id;
          cfConfig.zoneName = match.name;
        }
      }
    } catch {
      /* no Zone permission */
    }

    // Auto-select tunnel if only one exists
    if (cfConfig.accountId) {
      try {
        const tunnels = await client.listTunnels(cfConfig.accountId);
        const active = tunnels.filter((t) => !t.name.includes('deleted'));
        if (active.length === 1) {
          cfConfig.tunnelId = active[0].id;
          cfConfig.tunnelName = active[0].name;
        }
      } catch {
        /* no Tunnel permission */
      }
    }

    // Auto-create Access service token
    if (cfConfig.accountId) {
      try {
        const accessToken = await client.createAccessServiceToken(
          cfConfig.accountId,
          'homelab-orchestrator'
        );
        await configService.setConfig(
          'secrets.cfaccess',
          {
            cfAccessClientId: accessToken.client_id,
            cfAccessClientSecret: accessToken.client_secret,
          },
          true
        );
        cfConfig.accessTokenId = accessToken.id;
        cfConfig.accessTokenName = accessToken.name;
        cfConfig.accessClientId = accessToken.client_id;
      } catch {
        /* no Access permission */
      }
    }

    await configService.setConfig(getCloudflareConfigKey(orgId), cfConfig);

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'cloudflare',
      resourceId: 'connection',
      details: { accountName: cfConfig.accountName, orgId },
    });

    res.json({
      connected: true,
      accountName: cfConfig.accountName,
      accounts,
      accessTokenCreated: !!cfConfig.accessClientId,
    });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to connect to Cloudflare' });
  }
});

/** Disconnect — remove stored token and config. */
cloudflareRouter.post('/disconnect', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const configService = getConfigService();
    await configService.deleteConfig(getCloudflareTokenKey(orgId));
    await configService.deleteConfig(getCloudflareConfigKey(orgId));

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'cloudflare',
      resourceId: 'connection',
      details: { action: 'disconnected', orgId },
    });

    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ---------------------------------------------------------------------------
// Zones
// ---------------------------------------------------------------------------

cloudflareRouter.get('/zones', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const client = await getCfClientForOrg(orgId);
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
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const { zoneId, zoneName } = z
      .object({
        zoneId: z.string().min(1),
        zoneName: z.string().min(1),
      })
      .parse(req.body);

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
    cfConfig.zoneId = zoneId;
    cfConfig.zoneName = zoneName;
    await configService.setConfig(getCloudflareConfigKey(orgId), cfConfig);

    res.json({ success: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// ---------------------------------------------------------------------------
// Tunnels
// ---------------------------------------------------------------------------

cloudflareRouter.get('/tunnels', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const client = await getCfClientForOrg(orgId);
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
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
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const { tunnelId, tunnelName } = z
      .object({
        tunnelId: z.string().min(1),
        tunnelName: z.string().min(1),
      })
      .parse(req.body);

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
    cfConfig.tunnelId = tunnelId;
    cfConfig.tunnelName = tunnelName;
    await configService.setConfig(getCloudflareConfigKey(orgId), cfConfig);

    res.json({ success: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

/** Get tunnel token for cloudflared. */
cloudflareRouter.get('/tunnels/:tunnelId/token', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const client = await getCfClientForOrg(orgId);
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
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

cloudflareRouter.get('/dns', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const client = await getCfClientForOrg(orgId);
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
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
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const client = await getCfClientForOrg(orgId);
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
    if (!cfConfig.zoneId || !cfConfig.tunnelId) {
      return res.status(400).json({ error: 'Zone and tunnel must be selected first' });
    }

    const { subdomain } = z.object({ subdomain: z.string().min(1) }).parse(req.body);
    const record = await client.createCnameDnsRecord(
      cfConfig.zoneId,
      `${subdomain}.${cfConfig.zoneName}`,
      cfConfig.tunnelId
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

// ---------------------------------------------------------------------------
// Tunnel Ingress Rules
// ---------------------------------------------------------------------------

/** Get current tunnel ingress rules. */
cloudflareRouter.get('/tunnel-config', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const client = await getCfClientForOrg(orgId);
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
    if (!cfConfig.accountId || !cfConfig.tunnelId) {
      return res.status(400).json({ error: 'Account and tunnel must be selected' });
    }

    const config = await client.getTunnelConfig(cfConfig.accountId, cfConfig.tunnelId);
    res.json(config);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

/** Add an ingress rule to the selected tunnel. */
cloudflareRouter.post('/tunnel-config/ingress', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const client = await getCfClientForOrg(orgId);
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
    if (!cfConfig.accountId || !cfConfig.tunnelId) {
      return res.status(400).json({ error: 'Account and tunnel must be selected' });
    }

    const { hostname, service } = z
      .object({
        hostname: z.string().min(1),
        service: z.string().min(1),
      })
      .parse(req.body);

    const added = await client.addIngressRule(
      cfConfig.accountId,
      cfConfig.tunnelId,
      hostname,
      service
    );

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'cloudflare_tunnel',
      resourceId: cfConfig.tunnelId,
      details: { hostname, service, added },
    });

    res.json({ success: true, added });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

/** Remove an ingress rule by hostname. */
cloudflareRouter.delete('/tunnel-config/ingress/:hostname', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const client = await getCfClientForOrg(orgId);
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
    if (!cfConfig.accountId || !cfConfig.tunnelId) {
      return res.status(400).json({ error: 'Account and tunnel must be selected' });
    }

    const hostname = (req.params as Record<string, string>).hostname;
    const removed = await client.removeIngressRule(cfConfig.accountId, cfConfig.tunnelId, hostname);

    res.json({ success: true, removed });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// ---------------------------------------------------------------------------
// Access Service Tokens
// ---------------------------------------------------------------------------

/** List Access service tokens. */
cloudflareRouter.get('/access-tokens', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const client = await getCfClientForOrg(orgId);
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
    if (!cfConfig.accountId) return res.status(400).json({ error: 'No account selected' });

    const tokens = await client.listAccessServiceTokens(cfConfig.accountId);
    res.json(tokens);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

/** Create a new Access service token and auto-save to config. */
cloudflareRouter.post('/access-tokens', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const client = await getCfClientForOrg(orgId);
    if (!client) return res.status(400).json({ error: 'Cloudflare not connected' });

    const configService = getConfigService();
    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
    if (!cfConfig.accountId) return res.status(400).json({ error: 'No account selected' });

    const { name } = z
      .object({
        name: z.string().min(1).default('homelab-orchestrator'),
      })
      .parse(req.body || {});

    const token = await client.createAccessServiceToken(cfConfig.accountId, name);

    // Auto-save CF Access credentials for OpenBao and other services
    await configService.setConfig(
      'secrets.cfaccess',
      {
        cfAccessClientId: token.client_id,
        cfAccessClientSecret: token.client_secret,
      },
      true
    );

    // Also store in cf config for reference
    cfConfig.accessTokenId = token.id;
    cfConfig.accessTokenName = token.name;
    cfConfig.accessClientId = token.client_id;
    await configService.setConfig(getCloudflareConfigKey(orgId), cfConfig);

    await auditRequest(req, {
      action: 'CONFIG_UPDATED',
      resource: 'cloudflare_access',
      resourceId: token.id,
      details: { name: token.name, clientId: token.client_id },
    });

    res.json({
      id: token.id,
      name: token.name,
      client_id: token.client_id,
      // client_secret is only available at creation — we saved it already
      saved: true,
    });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

/** Select an existing Access service token (user must provide secret manually). */
cloudflareRouter.post('/access-tokens/select', async (req, res) => {
  try {
    const orgId = requireOrgId(req, res);
    if (!orgId) return;

    const { clientId, clientSecret } = z
      .object({
        clientId: z.string().min(1),
        clientSecret: z.string().min(1),
      })
      .parse(req.body);

    const configService = getConfigService();
    await configService.setConfig(
      'secrets.cfaccess',
      {
        cfAccessClientId: clientId,
        cfAccessClientSecret: clientSecret,
      },
      true
    );

    const cfConfig =
      (await configService.getConfig<CloudflareConfig>(getCloudflareConfigKey(orgId))) || {};
    cfConfig.accessClientId = clientId;
    await configService.setConfig(getCloudflareConfigKey(orgId), cfConfig);

    res.json({ success: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});
