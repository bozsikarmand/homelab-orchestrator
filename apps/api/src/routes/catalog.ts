import { Router } from 'express';
import { getFullCatalog, getServiceDefinition } from '../services/catalog.js';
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
