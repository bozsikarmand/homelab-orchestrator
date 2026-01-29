import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { authenticate, requireAdmin } from '../middleware/auth.js';

export const settingsRouter = Router();

settingsRouter.use(authenticate);

// Get all settings
settingsRouter.get('/', async (_req, res, next) => {
  try {
    const settings = await prisma.setting.findMany();

    // Mask encrypted values
    const masked = settings.map((s) => ({
      key: s.key,
      value: s.encrypted ? '********' : s.value,
      encrypted: s.encrypted,
      updatedAt: s.updatedAt,
    }));

    res.json({ settings: masked });
  } catch (err) {
    next(err);
  }
});

// Update settings
settingsRouter.put('/', requireAdmin, async (req, res, next) => {
  try {
    const updates = z.record(z.any()).parse(req.body);

    for (const [key, value] of Object.entries(updates)) {
      await prisma.setting.upsert({
        where: { key },
        update: { value: JSON.stringify(value) },
        create: { key, value: JSON.stringify(value) },
      });
    }

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});
