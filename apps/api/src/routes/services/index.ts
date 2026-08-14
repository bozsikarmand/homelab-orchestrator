import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireOrg } from '../../middleware/rbac.js';
import { coreRouter } from './core.js';
import { gameRouter } from './game.js';
import { apexRouter } from './apex.js';

export const servicesRouter: Router = Router();

servicesRouter.use(authenticate);
servicesRouter.use(requireOrg('VIEWER'));
servicesRouter.use('/', coreRouter);
servicesRouter.use('/', gameRouter);
servicesRouter.use('/', apexRouter);
