import { Router } from 'express';
import { getFullCatalog, getFullApplicationsCatalog, getServiceDefinition, clearCatalogCache } from '../services/catalog.js';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/error.js';

export const catalogRouter: Router = Router();

catalogRouter.use(authenticate);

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
  try {
    const catalog = await getFullApplicationsCatalog();
    res.json({ catalog });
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
    res.json({ message: 'Catalog cache refreshed', services: catalog.services.length, applications: apps.services.length });
  } catch (err) {
    next(err);
  }
});
