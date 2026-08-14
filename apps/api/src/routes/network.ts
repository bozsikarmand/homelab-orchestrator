import { providerRepository } from '../repositories/provider.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';

export const networkRouter: Router = Router();
networkRouter.use(authenticate);

networkRouter.get('/topology/:orgId', requireOrg('VIEWER'), async (req, res, next) => {
  try {
    const orgId = (req.params as Record<string, string>).orgId;

    const [providers, servers, services] = await Promise.all([
      providerRepository.findMany({
        where: { orgId },
        select: { id: true, name: true, type: true, region: true, providerGroup: true },
      }),
      serverRepository.findMany({
        where: { orgId },
        select: { id: true, name: true, ipAddress: true, providerId: true, status: true },
      }),
      serviceRepository.findMany({
        where: { orgId },
        select: {
          id: true,
          name: true,
          catalogSlug: true,
          serverId: true,
          ipAddress: true,
          status: true,
          dependsOn: true,
        },
      }),
    ]);

    const nodes: { id: string; type: string; label: string; meta: Record<string, unknown> }[] = [];
    const edges: { from: string; to: string; label?: string }[] = [];

    for (const p of providers) {
      nodes.push({
        id: p.id,
        type: 'provider',
        label: p.name,
        meta: { type: p.type, region: p.region, group: p.providerGroup },
      });
    }

    for (const s of servers) {
      nodes.push({
        id: s.id,
        type: 'server',
        label: s.name,
        meta: { ip: s.ipAddress, status: s.status },
      });
      if (s.providerId) edges.push({ from: s.providerId, to: s.id, label: 'hosts' });
    }

    for (const svc of services) {
      nodes.push({
        id: svc.id,
        type: 'service',
        label: svc.name,
        meta: { catalog: svc.catalogSlug, ip: svc.ipAddress, status: svc.status },
      });
      if (svc.serverId) edges.push({ from: svc.serverId, to: svc.id, label: 'runs' });
      for (const depId of svc.dependsOn) {
        edges.push({ from: depId, to: svc.id, label: 'depends' });
      }
    }

    // Add Cloudflare tunnel placeholder if any service uses Cloudflare
    const hasCloudflare = services.some(
      (s) => !['game-server', 'imported-vm'].includes(s.catalogSlug)
    );
    if (hasCloudflare) {
      const cfId = 'cloudflare';
      nodes.push({ id: cfId, type: 'gateway', label: 'Cloudflare Tunnel', meta: {} });
      for (const svc of services) {
        if (!['game-server', 'imported-vm'].includes(svc.catalogSlug)) {
          edges.push({ from: cfId, to: svc.id, label: 'ingress' });
        }
      }
    }

    res.json({ nodes, edges });
  } catch (err) {
    next(err);
  }
});
