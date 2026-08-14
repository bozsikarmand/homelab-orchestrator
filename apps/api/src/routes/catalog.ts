import { serviceTemplateRepository } from '../repositories/serviceTemplate.js';
import { Router } from 'express';
import { z } from 'zod';
import {
  getFullCatalog,
  getFullApplicationsCatalog,
  getServiceDefinition,
  clearCatalogCache,
} from '../services/catalog.js';
import { authenticate, requireResourceScope } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { AppError } from '../middleware/error.js';
import { auditRequest } from '../services/audit.js';

export const catalogRouter: Router = Router();

catalogRouter.use(authenticate);
catalogRouter.use(requireResourceScope('catalog'));

// List all available services
catalogRouter.get('/', async (_req, res, next) => {
  try {
    const catalog = await getFullCatalog();
    res.json({ catalog });
  } catch (err) {
    next(err);
  }
});

// Applications catalog (self-developed apps)
catalogRouter.get('/applications', async (_req, res, next) => {
  try {
    const catalog = await getFullApplicationsCatalog();
    res.json({ catalog });
  } catch (err) {
    next(err);
  }
});

// Get single service definition
catalogRouter.get('/:slug', async (req, res, next) => {
  try {
    const service = await getServiceDefinition(req.params.slug);

    if (!service) {
      throw new AppError(404, 'Service not found in catalog', 'NOT_FOUND');
    }

    res.json({ service });
  } catch (err) {
    next(err);
  }
});

// List custom templates for org
catalogRouter.get('/templates/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const templates = await serviceTemplateRepository.findMany({
      where: { orgId },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ templates });
  } catch (err) {
    next(err);
  }
});

const templateSchema = z.object({
  slug: z
    .string()
    .min(1)
    .max(50)
    .regex(/^[a-z0-9-]+$/),
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  category: z.string().max(50).default('custom'),
  icon: z.string().optional(),
  definition: z.any(),
  version: z.string().max(20).default('1.0.0'),
});

// Create custom template
catalogRouter.post('/templates/:orgId', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const data = templateSchema.parse(req.body);

    const template = await serviceTemplateRepository.create({
      data: { orgId, ...data, definition: data.definition as any },
    });

    await auditRequest(req, {
      action: 'ORG_SETTINGS_UPDATED',
      resource: 'organization',
      resourceId: orgId,
      details: { templateCreated: template.slug },
    });

    res.status(201).json(template);
  } catch (err) {
    next(err);
  }
});

// Update custom template
catalogRouter.put('/templates/:orgId/:id', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const { id } = req.params as Record<string, string>;
    const data = templateSchema.partial().parse(req.body);

    const template = await serviceTemplateRepository.update({
      where: { id },
      data: { ...data, definition: data.definition as any },
    });
    res.json(template);
  } catch (err) {
    next(err);
  }
});

// Delete custom template
catalogRouter.delete('/templates/:orgId/:id', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const { id } = req.params as Record<string, string>;
    await serviceTemplateRepository.delete({ where: { id } });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// Refresh catalog cache (picks up service.yaml edits without API restart)
catalogRouter.post('/refresh', async (_req, res, next) => {
  try {
    clearCatalogCache();
    const catalog = await getFullCatalog();
    const apps = await getFullApplicationsCatalog();
    res.json({
      message: 'Catalog cache refreshed',
      services: catalog.services.length,
      applications: apps.services.length,
    });
  } catch (err) {
    next(err);
  }
});
