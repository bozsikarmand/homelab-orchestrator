import { Router } from 'express';
import { z } from 'zod';
import argon2 from 'argon2';
import { prisma } from '../lib/prisma.js';
import { getConfigService } from '../services/config.js';
import { createProvider, isProviderSupported } from '../providers/registry.js';
import { authenticate } from '../middleware/auth.js';
import { requirePlatformAdmin } from '../middleware/auth.js';
import { audit } from '../services/audit.js';

export const setupRouter: Router = Router();

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const providerConfigSchema = z.object({
  type: z.enum(['PROXMOX', 'HETZNER', 'DIGITALOCEAN', 'AWS', 'BARE_METAL']),
  name: z.string().min(1).max(100),
  credentials: z.record(z.string(), z.unknown()),
});

const smtpConfigSchema = z.object({
  host: z.string().min(1, 'SMTP host is required'),
  port: z.number().int().min(1).max(65535),
  user: z.string().optional(),
  password: z.string().optional(),
  from: z.string().email('Invalid from email'),
  secure: z.boolean().optional(),
});

const adminSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  email: z.string().email('Invalid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  orgName: z.string().min(2, 'Organization name must be at least 2 characters'),
});

// ---------------------------------------------------------------------------
// Status (public)
// ---------------------------------------------------------------------------

setupRouter.get('/status', async (_req, res) => {
  try {
    const configService = getConfigService();
    const status = await configService.getSetupStatus();
    res.json(status);
  } catch (error) {
    console.error('Failed to get setup status:', error);
    res.json({ isComplete: false, currentStep: 'welcome', completedSteps: [], providers: {}, hasAdmin: false });
  }
});

// ---------------------------------------------------------------------------
// Pre-fill: detect provider config from environment
// ---------------------------------------------------------------------------

setupRouter.get('/prefill', async (_req, res) => {
  const prefill: Record<string, any> = {};

  // Proxmox API token from env (set by migrate script)
  const pveToken = process.env.PVE_API_TOKEN;
  const pveEndpoint = process.env.PVE_ENDPOINT;
  if (pveToken && pveEndpoint) {
    // Split combined token (user@realm!tokenid=secret) into tokenId + tokenSecret
    const eqIndex = pveToken.indexOf('=');
    const tokenId = eqIndex > 0 ? pveToken.substring(0, eqIndex) : '';
    const tokenSecret = eqIndex > 0 ? pveToken.substring(eqIndex + 1) : '';

    prefill.provider = {
      type: 'PROXMOX',
      name: 'Proxmox VE',
      credentials: {
        endpoint: pveEndpoint,
        tokenId,
        tokenSecret,
        insecureTls: true,
      },
    };
  }

  // Domain from env
  if (process.env.TRAEFIK_DOMAIN) {
    prefill.domain = process.env.TRAEFIK_DOMAIN;
  }

  res.json(prefill);
});

// ---------------------------------------------------------------------------
// Generate Proxmox API token (authenticates with root, creates service user + token)
// ---------------------------------------------------------------------------

setupRouter.post('/provider/generate-token', async (req, res) => {
  try {
    const { endpoint, username, password } = z.object({
      endpoint: z.string().url(),
      username: z.string().min(1).default('root@pam'),
      password: z.string().min(1),
    }).parse(req.body);

    const baseUrl = endpoint.replace(/\/+$/, '');

    // Use https.Agent for self-signed cert support (fetch/undici doesn't respect NODE_TLS_REJECT_UNAUTHORIZED)
    const https = await import('https');
    const agent = new https.Agent({ rejectUnauthorized: false });
    const http = await import('http');

    // Helper: make request to Proxmox API with self-signed cert support
    const pveRequest = (path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; data: any }> => {
      return new Promise((resolve, reject) => {
        const url = new URL(`${baseUrl}/api2/json${path}`);
        const isHttps = url.protocol === 'https:';
        const mod = isHttps ? https : http;

        const req = (mod as any).request(url, {
          method: options.method || 'GET',
          headers: options.headers || {},
          ...(isHttps ? { agent } : {}),
        }, (res: any) => {
          let body = '';
          res.on('data', (chunk: any) => body += chunk);
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode, data: JSON.parse(body) });
            } catch {
              resolve({ status: res.statusCode, data: body });
            }
          });
        });
        req.on('error', reject);
        if (options.body) req.write(options.body);
        req.end();
      });
    };

    // 1. Authenticate with password to get ticket
    const ticketRes = await pveRequest('/access/ticket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username, password }).toString(),
    });
    if (ticketRes.status !== 200) {
      throw new Error(`Authentication failed (${ticketRes.status}): check endpoint URL and password`);
    }
    const { ticket, CSRFPreventionToken } = ticketRes.data.data;

    const authHeaders = {
      Cookie: `PVEAuthCookie=${ticket}`,
      CSRFPreventionToken,
      'Content-Type': 'application/x-www-form-urlencoded',
    };

    // 2. Create orchestrator user (ignore if exists)
    const pveUser = 'orchestrator@pve';
    await pveRequest('/access/users', {
      method: 'POST',
      headers: authHeaders,
      body: new URLSearchParams({
        userid: pveUser,
        comment: 'Homelab Orchestrator service account',
      }).toString(),
    });

    // 3. Set permissions
    await pveRequest('/access/acl', {
      method: 'PUT',
      headers: authHeaders,
      body: new URLSearchParams({
        path: '/',
        users: pveUser,
        roles: 'PVEAdmin',
      }).toString(),
    });

    // 4. Delete existing token (if any) then create new one
    await pveRequest(`/access/users/${encodeURIComponent(pveUser)}/token/deploy`, {
      method: 'DELETE',
      headers: authHeaders,
    });

    const tokenRes = await pveRequest(`/access/users/${encodeURIComponent(pveUser)}/token/deploy`, {
      method: 'POST',
      headers: authHeaders,
      body: new URLSearchParams({ privsep: '0' }).toString(),
    });
    if (tokenRes.status !== 200) {
      throw new Error(`Token creation failed (${tokenRes.status})`);
    }

    // 5. Detect default node
    let defaultNode = '';
    try {
      const nodesRes = await pveRequest('/nodes', {
        headers: { Cookie: `PVEAuthCookie=${ticket}` },
      });
      const online = nodesRes.data?.data?.filter((n: any) => n.status === 'online');
      if (online?.length === 1) defaultNode = online[0].node;
    } catch { /* best effort */ }

    res.json({
      tokenId: tokenRes.data.data['full-tokenid'],
      tokenSecret: tokenRes.data.data.value,
      defaultNode,
    });
  } catch (error: any) {
    console.error('Token generation error:', error.message || error);
    res.status(400).json({ error: error.message || 'Failed to generate token' });
  }
});

// ---------------------------------------------------------------------------
// Step 1: Welcome
// ---------------------------------------------------------------------------

setupRouter.post('/welcome', async (_req, res) => {
  try {
    const configService = getConfigService();

    if (await configService.isSetupComplete()) {
      return res.status(400).json({ error: 'Setup is already complete' });
    }

    await configService.markStepComplete('welcome');
    const status = await configService.getSetupStatus();
    res.json({ success: true, status });
  } catch (error) {
    console.error('Failed to complete welcome step:', error);
    res.status(500).json({ error: 'Failed to complete welcome step' });
  }
});

// ---------------------------------------------------------------------------
// Step 2: Provider — test connection
// ---------------------------------------------------------------------------

setupRouter.post('/provider/test', async (req, res) => {
  try {
    const parsed = providerConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    if (!isProviderSupported(parsed.data.type)) {
      return res.status(400).json({ error: `Provider type ${parsed.data.type} is not supported` });
    }

    const provider = createProvider(parsed.data.type, parsed.data.credentials as Record<string, unknown>);
    const result = await provider.testConnection();
    provider.disconnect();

    res.json(result);
  } catch (error) {
    console.error('Failed to test provider:', error);
    res.status(500).json({ success: false, error: 'Connection test failed' });
  }
});

// ---------------------------------------------------------------------------
// Step 2: Provider — save
// ---------------------------------------------------------------------------

setupRouter.post('/provider', async (req, res) => {
  try {
    const configService = getConfigService();

    if (await configService.isSetupComplete()) {
      return res.status(400).json({ error: 'Setup is already complete' });
    }

    const parsed = providerConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    // Test connection first
    const provider = createProvider(parsed.data.type, parsed.data.credentials as Record<string, unknown>);
    const result = await provider.testConnection();
    provider.disconnect();

    if (!result.success) {
      return res.status(400).json({ error: result.message });
    }

    // Store provider config for creation after org is ready
    await configService.setConfig('setup.provider', {
      type: parsed.data.type,
      name: parsed.data.name,
      credentials: parsed.data.credentials,
    });
    await configService.markStepComplete('provider');

    const status = await configService.getSetupStatus();
    res.json({ success: true, status });
  } catch (error) {
    console.error('Failed to save provider:', error);
    res.status(500).json({ error: 'Failed to save provider configuration' });
  }
});

// ---------------------------------------------------------------------------
// Step 3: Email (optional — can skip)
// ---------------------------------------------------------------------------

setupRouter.post('/email/test', async (req, res) => {
  try {
    const parsed = smtpConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const configService = getConfigService();
    const result = await configService.testSmtpConnection(parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Failed to test SMTP:', error);
    res.status(500).json({ success: false, error: 'Connection test failed' });
  }
});

setupRouter.post('/email', async (req, res) => {
  try {
    const configService = getConfigService();

    if (await configService.isSetupComplete()) {
      return res.status(400).json({ error: 'Setup is already complete' });
    }

    // Skip email
    if (!req.body || Object.keys(req.body).length === 0 || req.body.skip) {
      await configService.markStepComplete('email');
      const status = await configService.getSetupStatus();
      return res.json({ success: true, skipped: true, status });
    }

    const parsed = smtpConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    await configService.setConfig('smtp.host', parsed.data.host);
    await configService.setConfig('smtp.port', parsed.data.port);
    if (parsed.data.user) await configService.setConfig('smtp.user', parsed.data.user);
    if (parsed.data.password) await configService.setConfig('smtp.password', parsed.data.password, true);
    await configService.setConfig('smtp.from', parsed.data.from);
    await configService.markStepComplete('email');

    const status = await configService.getSetupStatus();
    res.json({ success: true, status });
  } catch (error) {
    console.error('Failed to save SMTP:', error);
    res.status(500).json({ error: 'Failed to save SMTP configuration' });
  }
});

// ---------------------------------------------------------------------------
// Step 4: Admin account + org creation
// ---------------------------------------------------------------------------

setupRouter.post('/admin', async (req, res) => {
  try {
    const configService = getConfigService();

    if (await configService.isSetupComplete()) {
      return res.status(400).json({ error: 'Setup is already complete' });
    }

    const parsed = adminSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const { name, email, password, orgName } = parsed.data;

    // Check existing admin
    const existingAdmin = await prisma.user.findFirst({ where: { isPlatformAdmin: true } });
    if (existingAdmin) {
      return res.status(400).json({ error: 'Admin user already exists' });
    }

    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      return res.status(400).json({ error: 'Email is already in use' });
    }

    const hashedPassword = await argon2.hash(password);
    const orgSlug = orgName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

    // Create user + org + membership in transaction
    await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          name,
          email,
          password: hashedPassword,
          isPlatformAdmin: true,
          isActive: true,
        },
      });

      const org = await tx.organization.create({
        data: {
          name: orgName,
          slug: orgSlug,
          plan: 'FREE',
        },
      });

      await tx.orgMember.create({
        data: {
          orgId: org.id,
          userId: user.id,
          role: 'OWNER',
        },
      });

      // Create provider from saved setup config
      const providerConfig = await configService.getConfig<{
        type: string;
        name: string;
        credentials: Record<string, unknown>;
      }>('setup.provider');

      if (providerConfig) {
        await tx.provider.create({
          data: {
            orgId: org.id,
            type: providerConfig.type as any,
            name: providerConfig.name,
            credentials: providerConfig.credentials as any,
            status: 'CONNECTED',
          },
        });
      }
    });

    await configService.markStepComplete('admin');
    const status = await configService.getSetupStatus();
    res.json({ success: true, status });
  } catch (error) {
    console.error('Failed to create admin:', error);
    res.status(500).json({ error: 'Failed to create admin user' });
  }
});

// ---------------------------------------------------------------------------
// Step 5: Security (optional — CF Access + global SSH key)
// ---------------------------------------------------------------------------

setupRouter.post('/security', async (req, res) => {
  try {
    const configService = getConfigService();

    if (await configService.isSetupComplete()) {
      return res.status(400).json({ error: 'Setup is already complete' });
    }

    const body = z.object({
      cfAccessClientId: z.string().optional(),
      cfAccessClientSecret: z.string().optional(),
      globalSshKey: z.string().optional(),
    }).parse(req.body);

    // Save CF Access credentials
    if (body.cfAccessClientId && body.cfAccessClientSecret) {
      await configService.setConfig('secrets.cfaccess', {
        cfAccessClientId: body.cfAccessClientId,
        cfAccessClientSecret: body.cfAccessClientSecret,
      }, true);
    }

    // Save global SSH key
    if (body.globalSshKey) {
      await configService.setConfig('deploy.globalSshKey', body.globalSshKey, false);
    }

    await configService.markStepComplete('security');
    const status = await configService.getSetupStatus();
    res.json({ success: true, status });
  } catch (error) {
    console.error('Failed to save security settings:', error);
    res.status(500).json({ error: 'Failed to save security settings' });
  }
});

// ---------------------------------------------------------------------------
// Step 6: Backups (optional — enable scheduled backups)
// ---------------------------------------------------------------------------

setupRouter.post('/backups', async (req, res) => {
  try {
    const configService = getConfigService();

    if (await configService.isSetupComplete()) {
      return res.status(400).json({ error: 'Setup is already complete' });
    }

    const body = z.object({
      enabled: z.boolean(),
      retentionDays: z.number().int().min(1).max(365).optional(),
    }).parse(req.body);

    if (body.enabled) {
      // Enable all backup schedules with the configured retention
      const retention = body.retentionDays ?? 7;
      await prisma.backupSchedule.updateMany({
        data: {
          enabled: true,
          retentionDays: retention,
        },
      });

      // VM snapshots get longer retention (4x)
      await prisma.backupSchedule.updateMany({
        where: { type: 'VM_SNAPSHOT' },
        data: { retentionDays: Math.min(retention * 4, 90) },
      });
    }

    await configService.markStepComplete('backups');
    const status = await configService.getSetupStatus();
    res.json({ success: true, status });
  } catch (error) {
    console.error('Failed to configure backups:', error);
    res.status(500).json({ error: 'Failed to configure backups' });
  }
});

// ---------------------------------------------------------------------------
// Step 7: Complete
// ---------------------------------------------------------------------------

setupRouter.post('/complete', async (_req, res) => {
  try {
    const configService = getConfigService();

    if (await configService.isSetupComplete()) {
      return res.status(400).json({ error: 'Setup is already complete' });
    }

    const status = await configService.getSetupStatus();
    const requiredSteps = ['welcome', 'provider', 'admin'];
    const missing = requiredSteps.filter((s) => !status.completedSteps.includes(s));

    if (missing.length > 0) {
      return res.status(400).json({ error: `Missing required steps: ${missing.join(', ')}` });
    }

    await configService.completeSetup();

    await audit({ userId: undefined, orgId: undefined }, {
      action: 'CONFIG_UPDATED',
      resource: 'system',
      details: { event: 'SETUP_COMPLETED', completedSteps: status.completedSteps },
    });

    const finalStatus = await configService.getSetupStatus();
    res.json({ success: true, status: finalStatus });
  } catch (error) {
    console.error('Failed to complete setup:', error);
    res.status(500).json({ error: 'Failed to complete setup' });
  }
});

// ---------------------------------------------------------------------------
// Config view (admin only, post-setup)
// ---------------------------------------------------------------------------

setupRouter.get('/config', authenticate, requirePlatformAdmin, async (_req, res) => {
  try {
    const configService = getConfigService();
    const config = await configService.getAllConfig();
    res.json(config);
  } catch (error) {
    console.error('Failed to get config:', error);
    res.status(500).json({ error: 'Failed to get configuration' });
  }
});
