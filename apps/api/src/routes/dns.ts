import { dnsRecordRepository } from '../repositories/dnsRecord.js';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';

export const dnsRouter: Router = Router();

dnsRouter.use(authenticate);

dnsRouter.get('/records/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const zone = req.query.zone as string | undefined;
    const records = await dnsRecordRepository.findMany({
      where: { orgId, ...(zone ? { zone } : {}) },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ records });
  } catch (err) {
    next(err);
  }
});

dnsRouter.post('/records/:orgId', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;
    const body = z
      .object({
        zone: z.string().min(1),
        name: z.string().min(1),
        type: z.enum(['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS']),
        content: z.string().min(1),
        ttl: z.number().int().min(60).default(300),
        proxied: z.boolean().default(false),
      })
      .parse(req.body);

    const record = await dnsRecordRepository.create({ data: { orgId, ...body } });
    res.status(201).json({ record });
  } catch (err) {
    next(err);
  }
});

dnsRouter.put('/records/:orgId/:id', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const id = (req.params as Record<string, string>).id;
    const body = z
      .object({
        zone: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        type: z.enum(['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS']).optional(),
        content: z.string().min(1).optional(),
        ttl: z.number().int().min(60).optional(),
        proxied: z.boolean().optional(),
      })
      .parse(req.body);

    const record = await dnsRecordRepository.update({ where: { id }, data: body });
    res.json({ record });
  } catch (err) {
    next(err);
  }
});

dnsRouter.delete('/records/:orgId/:id', requireOrg('ADMIN'), async (req, res, next) => {
  try {
    await dnsRecordRepository.delete({ where: { id: (req.params as Record<string, string>).id } });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});
