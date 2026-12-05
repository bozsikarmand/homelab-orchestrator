import { orgMemberRepository } from '../repositories/orgMember.js';
import { providerRepository } from '../repositories/provider.js';
import { organizationRepository } from '../repositories/organization.js';
import { logger } from '../lib/logger.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireResourceScope } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { auditRequest } from '../services/audit.js';
import { createProvider, isProviderSupported } from '../providers/registry.js';
import { isBillingEnabled, PLAN_LIMITS } from '../services/billing.js';

export const providersRouter: Router = Router();

providersRouter.use(authenticate);
providersRouter.use(requireResourceScope('providers'));

// F-P8-007: optional provider region allow-list for data residency guarantees.
// Example: "eu-central-1,eu-west-1,us-east-1"
function getAllowedProviderRegions(): string[] {
  return (process.env.ALLOWED_PROVIDER_REGIONS || '')
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
}

const credentialsSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()])
);

/**
 * Proxmox node-scoped API calls (storage pools, VM ID allocation, deploys)
 * need credentials.defaultNode. UI flows can skip it — 2026-09-24 the missing
 * key surfaced as "No node specified" and killed the first APEX deploy — so
 * resolve it from the cluster itself before persisting.
 */
async function ensureDefaultNode(
  type: string,
  credentials: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (type !== 'PROXMOX' || credentials.defaultNode) return credentials;
  const infra = createProvider(type, credentials);
  try {
    const nodes = await (
      infra as { listNodes?: () => Promise<Array<{ name?: string }>> }
    ).listNodes?.();
    const first = nodes?.[0]?.name;
    if (first) return { ...credentials, defaultNode: String(first) };
  } catch {
    /* leave credentials untouched — the connection test reports the real error */
  } finally {
    infra.disconnect();
  }
  return credentials;
}

const createProviderSchema = z
  .object({
    orgId: z.string(),
    type: z.enum(['PROXMOX', 'HETZNER', 'DIGITALOCEAN', 'AWS', 'BARE_METAL']),
    name: z.string().min(1).max(100),
    region: z.string().max(50).optional(),
    providerGroup: z.string().max(50).optional(),
    credentials: credentialsSchema,
  })
  .refine(
    (data) => {
      const allowed = getAllowedProviderRegions();
      if (!data.region || allowed.length === 0) return true;
      return allowed.includes(data.region.toLowerCase());
    },
    {
      message: 'Provider region is not allowed by the platform residency policy',
      path: ['region'],
    }
  );

// List providers for org
providersRouter.get('/:orgId', requireOrg('VIEWER'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;

    const providers = await providerRepository.findMany({
      where: { orgId },
      include: {
        _count: { select: { servers: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json(
      providers.map((p) => ({
        ...p,
        credentials: maskCredentials(p.credentials as Record<string, unknown>),
      }))
    );
  } catch (error) {
    logger.error('Failed to list providers:', error);
    res.status(500).json({ error: 'Failed to list providers' });
  }
});

// Get provider details
providersRouter.get('/:orgId/:providerId', requireOrg('VIEWER'), async (req, res) => {
  try {
    const { providerId } = req.params as Record<string, string>;

    const provider = await providerRepository.findUnique({
      where: { id: providerId },
      include: {
        _count: { select: { servers: true } },
      },
    });

    if (!provider) {
      return res.status(404).json({ error: 'Provider not found' });
    }

    // Mask credentials
    res.json({
      ...provider,
      credentials: maskCredentials(provider.credentials as Record<string, unknown>),
    });
  } catch (error) {
    logger.error('Failed to get provider:', error);
    res.status(500).json({ error: 'Failed to get provider' });
  }
});

// Create provider
providersRouter.post('/', async (req, res) => {
  try {
    const data = createProviderSchema.parse(req.body);

    // Check org access
    const member = await orgMemberRepository.findUnique({
      where: { orgId_userId: { orgId: data.orgId, userId: req.user!.userId } },
    });

    if (!member || !['OWNER', 'ADMIN'].includes(member.role)) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    // Custom (non-Proxmox) providers require the custom_providers feature.
    if (isBillingEnabled() && data.type !== 'PROXMOX') {
      const org = await organizationRepository.findUnique({
        where: { id: data.orgId },
        select: { plan: true },
      });
      const allowedFeatures = org?.plan ? (PLAN_LIMITS[org.plan]?.features ?? []) : [];
      if (!allowedFeatures.includes('custom_providers')) {
        return res.status(403).json({
          error: 'Custom cloud providers require an ENTERPRISE plan',
          feature: 'custom_providers',
        });
      }
    }

    const resolvedCredentials = await ensureDefaultNode(data.type, data.credentials);

    const provider = await providerRepository.create({
      data: {
        orgId: data.orgId,
        type: data.type,
        name: data.name,
        region: data.region,
        providerGroup: data.providerGroup,
        credentials: resolvedCredentials as any,
      },
    });

    await auditRequest(req, {
      action: 'PROVIDER_CREATED',
      resource: 'provider',
      resourceId: provider.id,
      details: { type: data.type, name: data.name },
    });

    res.status(201).json({
      ...provider,
      credentials: maskCredentials(provider.credentials as Record<string, unknown>),
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('Failed to create provider:', error);
    res.status(500).json({ error: 'Failed to create provider' });
  }
});

// Test provider connection
providersRouter.post('/:orgId/:providerId/test', requireOrg('ADMIN'), async (req, res) => {
  try {
    const { providerId } = req.params as Record<string, string>;

    const provider = await providerRepository.findUnique({
      where: { id: providerId },
    });

    if (!provider) {
      return res.status(404).json({ error: 'Provider not found' });
    }

    if (!isProviderSupported(provider.type)) {
      return res.status(400).json({ error: `Provider type ${provider.type} is not yet supported` });
    }

    const infra = createProvider(provider.type, provider.credentials as Record<string, unknown>);
    const result = await infra.testConnection();
    infra.disconnect();

    await providerRepository.update({
      where: { id: providerId },
      data: { status: result.success ? 'CONNECTED' : 'ERROR' },
    });

    await auditRequest(req, {
      action: 'PROVIDER_TESTED',
      resource: 'provider',
      resourceId: providerId,
      details: { success: result.success, message: result.message },
    });

    res.json(result);
  } catch (error) {
    logger.error('Failed to test provider:', error);
    res.status(500).json({ error: 'Failed to test provider connection' });
  }
});

// Get next available VM ID (Proxmox only)
providersRouter.get('/:orgId/:providerId/next-vmid', requireOrg('VIEWER'), async (req, res) => {
  try {
    const { providerId } = req.params as Record<string, string>;

    const provider = await providerRepository.findUnique({
      where: { id: providerId },
    });

    if (!provider) {
      return res.status(404).json({ error: 'Provider not found' });
    }

    if (provider.type !== 'PROXMOX') {
      return res.status(400).json({ error: 'Only Proxmox providers support VM ID allocation' });
    }

    const infra = createProvider(provider.type, provider.credentials as Record<string, unknown>);
    try {
      const vmId = await (infra as any).getNextVmId();
      res.json({ vmId });
    } finally {
      infra.disconnect();
    }
  } catch (error) {
    logger.error('Failed to get next VM ID:', error);
    res.status(500).json({ error: 'Failed to get next VM ID' });
  }
});

// List storage pools (Proxmox only)
providersRouter.get('/:orgId/:providerId/storage-pools', requireOrg('VIEWER'), async (req, res) => {
  try {
    const { providerId } = req.params as Record<string, string>;

    const provider = await providerRepository.findUnique({
      where: { id: providerId },
    });

    if (!provider) {
      return res.status(404).json({ error: 'Provider not found' });
    }

    if (provider.type !== 'PROXMOX') {
      return res.status(400).json({ error: 'Only Proxmox providers support storage pools' });
    }

    const infra = createProvider(provider.type, provider.credentials as Record<string, unknown>);
    try {
      const pools = await (infra as any).listStoragePools();
      res.json({ pools });
    } finally {
      infra.disconnect();
    }
  } catch (error) {
    logger.error('Failed to list storage pools:', error);
    res.status(500).json({ error: 'Failed to list storage pools' });
  }
});

function isAllowedRegion(region: string | undefined): boolean {
  const allowed = getAllowedProviderRegions();
  if (!region || allowed.length === 0) return true;
  return allowed.includes(region.toLowerCase());
}

// Update provider
providersRouter.put('/:orgId/:providerId', requireOrg('ADMIN'), async (req, res) => {
  try {
    const { providerId } = req.params as Record<string, string>;
    const { name, region, providerGroup, credentials } = req.body;

    if (!isAllowedRegion(region)) {
      return res
        .status(400)
        .json({ error: 'Provider region is not allowed by the platform residency policy' });
    }

    const provider = await providerRepository.findUnique({
      where: { id: providerId },
    });

    if (!provider) {
      return res.status(404).json({ error: 'Provider not found' });
    }

    // Merge credentials: keep original values for masked fields (containing ********)
    let mergedCredentials: Record<string, unknown> | undefined = undefined;
    if (credentials) {
      const existing = (provider.credentials as Record<string, unknown>) || {};
      mergedCredentials = { ...existing };
      for (const [key, value] of Object.entries(credentials)) {
        if (typeof value === 'string' && value.includes('********')) {
          // Keep original value — user didn't change this field
          continue;
        }
        mergedCredentials[key] = value;
      }
      mergedCredentials = await ensureDefaultNode(provider.type, mergedCredentials);
    }

    const updated = await providerRepository.update({
      where: { id: providerId },
      data: {
        ...(name && { name }),
        ...(region !== undefined && { region }),
        ...(providerGroup !== undefined && { providerGroup }),
        ...(mergedCredentials && { credentials: mergedCredentials }),
      },
    });

    await auditRequest(req, {
      action: 'PROVIDER_UPDATED',
      resource: 'provider',
      resourceId: providerId,
      details: { name: updated.name },
    });

    res.json(updated);
  } catch (error) {
    logger.error('Failed to update provider:', error);
    res.status(500).json({ error: 'Failed to update provider' });
  }
});

// Delete provider
providersRouter.delete('/:orgId/:providerId', requireOrg('ADMIN'), async (req, res) => {
  try {
    const { providerId } = req.params as Record<string, string>;

    const provider = await providerRepository.findUnique({
      where: { id: providerId },
      include: { _count: { select: { servers: true } } },
    });

    if (!provider) {
      return res.status(404).json({ error: 'Provider not found' });
    }

    if (provider._count.servers > 0) {
      return res.status(400).json({ error: 'Cannot delete provider with active servers' });
    }

    await providerRepository.delete({ where: { id: providerId } });

    await auditRequest(req, {
      action: 'PROVIDER_DELETED',
      resource: 'provider',
      resourceId: providerId,
      details: { name: provider.name, type: provider.type },
    });

    res.json({ message: 'Provider deleted' });
  } catch (error) {
    logger.error('Failed to delete provider:', error);
    res.status(500).json({ error: 'Failed to delete provider' });
  }
});

function maskCredentials(creds: Record<string, unknown>): Record<string, unknown> {
  const sensitivePatterns = ['token', 'secret', 'password', 'key', 'credential'];
  const masked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(creds)) {
    const keyLower = key.toLowerCase();
    if (typeof value === 'string' && sensitivePatterns.some((p) => keyLower.includes(p))) {
      masked[key] = value.length > 4 ? value.substring(0, 2) + '••••••••' : '••••••••';
    } else {
      masked[key] = value;
    }
  }
  return masked;
}
