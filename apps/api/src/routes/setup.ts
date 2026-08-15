import { backupScheduleRepository } from '../repositories/backupSchedule.js';
import { sessionRepository } from '../repositories/session.js';
import { userRepository } from '../repositories/user.js';
import { logger } from '../lib/logger.js';
import { Router } from 'express';
import { z } from 'zod';
import argon2 from 'argon2';
import { prisma } from '../lib/prisma.js';
import { getConfigService } from '../services/config.js';
import { createProvider, isProviderSupported } from '../providers/registry.js';
import { authenticate } from '../middleware/auth.js';
import { requirePlatformAdmin } from '../middleware/auth.js';
import {
  getCloudflareConfigKey,
  getCloudflareTokenKey,
} from '../services/cloudflare.js';
import { audit } from '../services/audit.js';
import {
  generateAccessToken,
  generateRefreshToken,
  getRefreshTokenExpiry,
  hashRefreshToken,
} from '../utils/jwt.js';
import { setAuthCookies } from '../utils/cookies.js';
import { checkPwnedPassword } from '../utils/password-check.js';
import { rateLimit } from '../middleware/rateLimit.js';

export const setupRouter: Router = Router();

// Rate limit setup mutations: 30 req/min per IP (generous for wizard flow, but blocks abuse)
const setupRateLimit = rateLimit({ windowMs: 60_000, maxRequests: 30, prefix: 'rl:setup' });
setupRouter.use((req, res, next) => {
  if (req.method !== 'GET') return setupRateLimit(req, res, next);
  next();
});

// Block all setup modifications after setup is complete (except status/prefill)
setupRouter.use(async (req, _res, next) => {
  if (req.method === 'GET') return next(); // Allow status checks and prefill
  const configService = getConfigService();
  if (await configService.isSetupComplete()) {
    return _res
      .status(403)
      .json({ error: 'Setup is already complete. Use settings to modify configuration.' });
  }
  next();
});

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const providerConfigSchema = z.object({
  type: z.enum(['PROXMOX', 'HETZNER', 'DIGITALOCEAN', 'AWS', 'BARE_METAL']),
  name: z.string().min(1).max(100),
  credentials: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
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
    logger.error('Failed to get setup status:', error);
    res.json({
      isComplete: false,
      currentStep: 'welcome',
      completedSteps: [],
      providers: {},
      hasAdmin: false,
    });
  }
});

// ---------------------------------------------------------------------------
// Pre-fill: detect provider config from environment
// ---------------------------------------------------------------------------

setupRouter.get('/prefill', async (_req, res) => {
  const prefill: Record<string, any> = {};
  const configService = getConfigService();

  // Proxmox API token from encrypted SystemConfig (migrated from .env)
  const pveToken = await configService.getConfig<string>('secrets.pveApiToken');
  const pveEndpoint = process.env.PVE_ENDPOINT;
  if (pveToken && pveEndpoint) {
    // Split combined token (user@realm!tokenid=secret) into tokenId.
    // The secret portion is never returned; only a flag indicates that a token is configured.
    const eqIndex = pveToken.indexOf('=');
    const tokenId = eqIndex > 0 ? pveToken.substring(0, eqIndex) : '';

    prefill.provider = {
      type: 'PROXMOX',
      name: 'Proxmox VE',
      credentials: {
        endpoint: pveEndpoint,
        tokenId,
        tokenConfigured: true,
        // F-P2-005: never prefill insecure TLS in production.
        insecureTls: process.env.NODE_ENV !== 'production',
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
// Cloudflare connect (during setup — no auth required)
// ---------------------------------------------------------------------------

setupRouter.post('/cloudflare/connect', authenticate, async (req, res) => {
  try {
    const orgId = req.user?.orgId;
    if (!orgId) return res.status(400).json({ error: 'No organization context' });

    const { CloudflareClient } = await import('../services/cloudflare.js');
    const { apiToken } = z.object({ apiToken: z.string().min(1) }).parse(req.body);

    const client = new CloudflareClient(apiToken);
    await client.verify();

    const configService = getConfigService();
    await configService.setConfig(getCloudflareTokenKey(orgId), apiToken, true);

    const cfConfig: Record<string, any> = {};

    try {
      const accounts = await client.listAccounts();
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
        // Try to match with configured domain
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
        const active = tunnels.filter((t: any) => !t.name.includes('deleted'));
        if (active.length === 1) {
          cfConfig.tunnelId = active[0].id;
          cfConfig.tunnelName = active[0].name;
        }
      } catch {
        /* no Tunnel permission */
      }
    }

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
        cfConfig.accessClientId = accessToken.client_id;
      } catch {
        /* no Access permission */
      }
    }

    await configService.setConfig(getCloudflareConfigKey(orgId), cfConfig);
    res.json({ connected: true, accountName: cfConfig.accountName });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Failed to connect to Cloudflare' });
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
    logger.error('Failed to complete welcome step:', error);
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

    const provider = createProvider(
      parsed.data.type,
      parsed.data.credentials as Record<string, unknown>
    );
    const result = await provider.testConnection();
    provider.disconnect();

    res.json(result);
  } catch (error) {
    logger.error('Failed to test provider:', error);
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
    const provider = createProvider(
      parsed.data.type,
      parsed.data.credentials as Record<string, unknown>
    );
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
    logger.error('Failed to save provider:', error);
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
    logger.error('Failed to test SMTP:', error);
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
    if (parsed.data.password)
      await configService.setConfig('smtp.pass', parsed.data.password, true);
    await configService.setConfig('smtp.from', parsed.data.from);
    await configService.markStepComplete('email');

    const status = await configService.getSetupStatus();
    res.json({ success: true, status });
  } catch (error) {
    logger.error('Failed to save SMTP:', error);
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
    const existingAdmin = await userRepository.findFirst({ where: { isPlatformAdmin: true } });
    if (existingAdmin) {
      return res.status(400).json({ error: 'Admin user already exists' });
    }

    const existingUser = await userRepository.findUnique({ where: { email } });
    if (existingUser) {
      return res.status(400).json({ error: 'Email is already in use' });
    }

    // Check password against Have I Been Pwned database
    const breachCount = await checkPwnedPassword(password);
    if (breachCount > 0) {
      return res.status(400).json({
        error: `This password has appeared in ${breachCount.toLocaleString()} data breaches. Please choose a different password.`,
      });
    }

    const hashedPassword = await argon2.hash(password);
    const orgSlug = orgName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    // Create user + org + membership in transaction
    const { user, org } = await prisma.$transaction(async (tx) => {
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
        const provider = await tx.provider.create({
          data: {
            orgId: org.id,
            type: providerConfig.type as any,
            name: providerConfig.name,
            credentials: providerConfig.credentials as any,
            status: 'CONNECTED',
          },
        });

        // Auto-create server from provider (Proxmox host)
        const creds = providerConfig.credentials as Record<string, any>;
        const endpoint = (creds.endpoint as string) || '';
        const hostname = endpoint.replace(/^https?:\/\//, '').replace(/:\d+\/?$/, '');

        await tx.server.create({
          data: {
            orgId: org.id,
            providerId: provider.id,
            name: creds.defaultNode || providerConfig.name,
            ipAddress: hostname,
            sshUser: 'root',
            status: 'CONNECTED',
          },
        });
      }

      return { user, org };
    });

    // Auto-login: generate session tokens + set cookies
    const accessToken = generateAccessToken({
      userId: user.id,
      email: user.email,
      orgId: org.id,
      orgRole: 'OWNER',
    });
    const refreshToken = generateRefreshToken();
    await sessionRepository.create({
      data: {
        userId: user.id,
        refreshToken: hashRefreshToken(refreshToken),
        expiresAt: getRefreshTokenExpiry(),
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      },
    });
    setAuthCookies(res, accessToken, refreshToken);

    await configService.markStepComplete('admin');
    const status = await configService.getSetupStatus();
    res.json({ success: true, status });
  } catch (error) {
    logger.error('Failed to create admin:', error);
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

    const body = z
      .object({
        cfAccessClientId: z.string().optional(),
        cfAccessClientSecret: z.string().optional(),
        globalSshKey: z.string().optional(),
      })
      .parse(req.body);

    // Save CF Access credentials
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

    // Save global SSH key
    if (body.globalSshKey) {
      await configService.setConfig('deploy.globalSshKey', body.globalSshKey, false);
    }

    await configService.markStepComplete('security');
    const status = await configService.getSetupStatus();
    res.json({ success: true, status });
  } catch (error) {
    logger.error('Failed to save security settings:', error);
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

    const body = z
      .object({
        enabled: z.boolean(),
        retentionDays: z.number().int().min(1).max(365).optional(),
      })
      .parse(req.body);

    if (body.enabled) {
      // Enable all backup schedules with the configured retention
      const retention = body.retentionDays ?? 7;
      await backupScheduleRepository.updateMany({
        data: {
          enabled: true,
          retentionDays: retention,
        },
      });

      // VM snapshots get longer retention (4x)
      await backupScheduleRepository.updateMany({
        where: { type: 'VM_SNAPSHOT' },
        data: { retentionDays: Math.min(retention * 4, 90) },
      });
    }

    await configService.markStepComplete('backups');
    const status = await configService.getSetupStatus();
    res.json({ success: true, status });
  } catch (error) {
    logger.error('Failed to configure backups:', error);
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

    await audit(
      { userId: undefined, orgId: undefined },
      {
        action: 'CONFIG_UPDATED',
        resource: 'system',
        details: { event: 'SETUP_COMPLETED', completedSteps: status.completedSteps },
      }
    );

    const finalStatus = await configService.getSetupStatus();
    res.json({ success: true, status: finalStatus });
  } catch (error) {
    logger.error('Failed to complete setup:', error);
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
    logger.error('Failed to get config:', error);
    res.status(500).json({ error: 'Failed to get configuration' });
  }
});
