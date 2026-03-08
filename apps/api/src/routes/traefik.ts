import { Router } from 'express';
import { createHash } from 'crypto';
import { prisma } from '../lib/prisma.js';

export const traefikRouter: Router = Router();

const TRAEFIK_DOMAIN = process.env.TRAEFIK_DOMAIN || 'armands.dev';

/**
 * Generate Apache-style MD5 htpasswd hash for Traefik basicAuth.
 * Uses SHA1 ({SHA}) format which Traefik supports.
 */
function htpasswdHash(user: string, password: string): string {
  const sha1 = createHash('sha1').update(password).digest('base64');
  return `${user}:{SHA}${sha1}`;
}

/**
 * Extract admin URL and port from service outputs.
 * Returns { url, scheme, host, port } or null.
 */
function getServiceBackend(service: { ipAddress: string | null; outputs: unknown }): string | null {
  const outputs = service.outputs as Record<string, unknown> | null;

  if (outputs) {
    for (const key of ['api_addr', 'admin_url', 'web_url', 'url']) {
      const val = outputs[key];
      if (val) {
        const raw = typeof val === 'object' && val !== null ? (val as Record<string, unknown>).value : String(val);
        if (typeof raw === 'string' && raw.startsWith('http')) return raw;
      }
    }
  }

  if (service.ipAddress) {
    return `http://${service.ipAddress}`;
  }

  return null;
}

/**
 * Traefik HTTP Provider endpoint.
 * Returns dynamic configuration for all RUNNING services.
 * No auth — secured by shared secret in query param.
 */
traefikRouter.get('/config', async (req, res, next) => {
  try {
    const secret = process.env.TRAEFIK_PROVIDER_SECRET;
    if (secret && req.query.secret !== secret) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const services = await prisma.service.findMany({
      where: { status: 'RUNNING' },
      select: {
        id: true,
        catalogSlug: true,
        name: true,
        ipAddress: true,
        outputs: true,
      },
    });

    const routers: Record<string, unknown> = {};
    const traefikServices: Record<string, unknown> = {};

    for (const service of services) {
      const routerName = `svc-${service.catalogSlug}`;
      const host = `${service.catalogSlug}.${TRAEFIK_DOMAIN}`;

      // Traefik dashboard uses the built-in api@internal service
      if (service.catalogSlug === 'traefik') {
        routers[routerName] = {
          rule: `Host(\`${host}\`)`,
          service: 'api@internal',
          entryPoints: ['websecure'],
          tls: {},
        };
        continue;
      }

      const backendUrl = getServiceBackend(service);
      if (!backendUrl) continue;

      routers[routerName] = {
        rule: `Host(\`${host}\`)`,
        service: routerName,
        entryPoints: ['websecure'],
        tls: {},
      };

      traefikServices[routerName] = {
        loadBalancer: {
          servers: [{ url: backendUrl }],
          serversTransport: 'insecure-skip-verify',
        },
      };
    }

    // Build response — only include non-empty sections
    const http: Record<string, unknown> = {};

    if (Object.keys(routers).length > 0) {
      http.routers = routers;
    }

    if (Object.keys(traefikServices).length > 0) {
      http.services = traefikServices;

      // Only include serversTransport when there are actual backend services
      http.serversTransports = {
        'insecure-skip-verify': {
          insecureSkipVerify: true,
        },
      };
    }

    res.json({ http });
  } catch (err) {
    next(err);
  }
});
