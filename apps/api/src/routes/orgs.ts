import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { auditRequest } from '../services/audit.js';
import { getConfigService } from '../services/config.js';

export const orgsRouter: Router = Router();

// List user's organizations
orgsRouter.get('/', authenticate, async (req, res) => {
  try {
    const memberships = await prisma.orgMember.findMany({
      where: { userId: req.user!.userId },
      include: {
        org: {
          include: {
            _count: { select: { members: true, servers: true, services: true } },
          },
        },
      },
    });

    res.json(memberships.map((m) => ({
      ...m.org,
      role: m.role,
    })));
  } catch (error) {
    console.error('Failed to list orgs:', error);
    res.status(500).json({ error: 'Failed to list organizations' });
  }
});

// Cost report for org
orgsRouter.get('/:orgId/costs', authenticate, requireOrg('VIEWER'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;

    const servers = await prisma.server.findMany({
      where: { orgId },
      select: { id: true, name: true, costCurrency: true, costPerHour: true, status: true },
    });

    const services = await prisma.service.findMany({
      where: { orgId },
      select: { id: true, name: true, catalogSlug: true, costCurrency: true, monthlyCost: true, status: true },
    });

    const hoursInMonth = 730;
    const serverTotal = servers.reduce((sum, s) => sum + Number(s.costPerHour) * hoursInMonth, 0);
    const serviceTotal = services.reduce((sum, s) => sum + Number(s.monthlyCost), 0);

    res.json({
      currency: servers[0]?.costCurrency || services[0]?.costCurrency || 'EUR',
      servers: servers.map((s) => ({ ...s, monthlyCost: Number(s.costPerHour) * hoursInMonth })),
      services,
      total: serverTotal + serviceTotal,
    });
  } catch (error) {
    console.error('Failed to get cost report:', error);
    res.status(500).json({ error: 'Failed to get cost report' });
  }
});

// Get org details
orgsRouter.get('/:orgId', authenticate, requireOrg('VIEWER'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;

    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      include: {
        _count: { select: { members: true, servers: true, services: true, jobs: true } },
      },
    });

    if (!org) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    res.json({ ...org, currentRole: req.orgMember!.role });
  } catch (error) {
    console.error('Failed to get org:', error);
    res.status(500).json({ error: 'Failed to get organization' });
  }
});

const createOrgSchema = z.object({
  name: z.string().min(1).max(100),
  slug: z.string().min(2).max(50).regex(/^[a-z0-9-]+$/),
});

// Create organization
orgsRouter.post('/', authenticate, async (req, res) => {
  try {
    const data = createOrgSchema.parse(req.body);

    const existing = await prisma.organization.findUnique({
      where: { slug: data.slug },
    });

    if (existing) {
      return res.status(400).json({ error: 'Slug already taken' });
    }

    const org = await prisma.$transaction(async (tx) => {
      const org = await tx.organization.create({ data });

      await tx.orgMember.create({
        data: {
          orgId: org.id,
          userId: req.user!.userId,
          role: 'OWNER',
        },
      });

      return org;
    });

    await auditRequest(req, {
      action: 'ORG_CREATED',
      resource: 'organization',
      resourceId: org.id,
      details: { name: org.name, slug: org.slug },
    });

    res.status(201).json(org);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    console.error('Failed to create org:', error);
    res.status(500).json({ error: 'Failed to create organization' });
  }
});

// Update organization
orgsRouter.patch('/:orgId', authenticate, requireOrg('ADMIN'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const updateSchema = z.object({
      name: z.string().min(1).max(100).optional(),
    });

    const data = updateSchema.parse(req.body);

    const org = await prisma.organization.update({
      where: { id: orgId },
      data,
    });

    await auditRequest(req, {
      action: 'ORG_UPDATED',
      resource: 'organization',
      resourceId: org.id,
      details: data,
    });

    res.json(org);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    console.error('Failed to update org:', error);
    res.status(500).json({ error: 'Failed to update organization' });
  }
});

// List org members
orgsRouter.get('/:orgId/members', authenticate, requireOrg('VIEWER'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;

    const members = await prisma.orgMember.findMany({
      where: { orgId },
      include: {
        user: { select: { id: true, email: true, name: true, createdAt: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    res.json(members);
  } catch (error) {
    console.error('Failed to list members:', error);
    res.status(500).json({ error: 'Failed to list members' });
  }
});

// Add member to org
orgsRouter.post('/:orgId/members', authenticate, requireOrg('ADMIN'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const addMemberSchema = z.object({
      email: z.string().email(),
      role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']),
    });

    const { email, role } = addMemberSchema.parse(req.body);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const existing = await prisma.orgMember.findUnique({
      where: { orgId_userId: { orgId, userId: user.id } },
    });
    if (existing) {
      return res.status(400).json({ error: 'User is already a member' });
    }

    const member = await prisma.orgMember.create({
      data: { orgId, userId: user.id, role },
      include: {
        user: { select: { id: true, email: true, name: true } },
      },
    });

    await auditRequest(req, {
      action: 'ORG_MEMBER_ADDED',
      resource: 'org_member',
      resourceId: member.id,
      details: { email, role },
    });

    res.status(201).json(member);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    console.error('Failed to add member:', error);
    res.status(500).json({ error: 'Failed to add member' });
  }
});

// Remove member from org
orgsRouter.delete('/:orgId/members/:memberId', authenticate, requireOrg('ADMIN'), async (req, res) => {
  try {
    const { memberId } = req.params as Record<string, string>;

    const member = await prisma.orgMember.findUnique({
      where: { id: memberId },
      include: { user: { select: { email: true } } },
    });

    if (!member) {
      return res.status(404).json({ error: 'Member not found' });
    }

    if (member.role === 'OWNER') {
      return res.status(400).json({ error: 'Cannot remove the owner' });
    }

    await prisma.orgMember.delete({ where: { id: memberId } });

    await auditRequest(req, {
      action: 'ORG_MEMBER_REMOVED',
      resource: 'org_member',
      resourceId: memberId,
      details: { email: member.user.email },
    });

    res.json({ message: 'Member removed' });
  } catch (error) {
    console.error('Failed to remove member:', error);
    res.status(500).json({ error: 'Failed to remove member' });
  }
});

// ---------------------------------------------------------------------------
// Org settings (domain, network, etc.)
// ---------------------------------------------------------------------------

// Get org settings
orgsRouter.get('/:orgId/settings', authenticate, requireOrg('VIEWER'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const configService = getConfigService();
    const settings = await configService.getOrgSettings(orgId);
    res.json(settings);
  } catch (error) {
    console.error('Failed to get org settings:', error);
    res.status(500).json({ error: 'Failed to get org settings' });
  }
});

const orgSettingsSchema = z.object({
  domain: z.string().max(253).optional(),
  defaultGateway: z.string().max(45).optional(),
  subnetMask: z.string().max(5).optional(),
}).passthrough();

// Update org settings
orgsRouter.put('/:orgId/settings', authenticate, requireOrg('ADMIN'), async (req, res) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const data = orgSettingsSchema.parse(req.body);
    const configService = getConfigService();
    await configService.setOrgSettings(orgId, data);

    await auditRequest(req, {
      action: 'ORG_SETTINGS_UPDATED',
      resource: 'organization',
      resourceId: orgId,
      details: data,
    });

    const settings = await configService.getOrgSettings(orgId);
    res.json(settings);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    console.error('Failed to update org settings:', error);
    res.status(500).json({ error: 'Failed to update org settings' });
  }
});
