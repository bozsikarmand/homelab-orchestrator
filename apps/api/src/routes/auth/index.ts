import { Router } from 'express';
import { bootstrapRouter } from './bootstrap.js';
import { oidcRouter } from './oidc.js';
import { sessionRouter } from './session.js';
import { backchannelRouter } from './backchannel.js';

export const authRouter: Router = Router();

authRouter.use(bootstrapRouter);
authRouter.use(oidcRouter);
authRouter.use(sessionRouter);
authRouter.use(backchannelRouter);
