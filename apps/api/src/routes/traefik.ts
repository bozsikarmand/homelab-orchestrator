import { serviceRepository } from '../repositories/service.js';
import { Router } from 'express';
import { getConfigService } from '../services/config.js';
import { getServiceDefinition } from '../services/catalog.js';

export const traefikRouter: Router = Router();

/**
 * Extract admin URL and port from service outputs.
 * Returns { url, scheme, host, port } or null.
 */
function getServiceBackend(service: {
  ipAddress: string | null;
  outputs: unknown;
  catalogSlug?: string;
}): string | null {
  const outputs = service.outputs as Record<string, unknown> | null;

  // Prefer IP-based URL for Traefik routing (avoid circular proxy through public domain)
  if (service.ipAddress) {
    // Container-mode services expose a specific host port on the shared container host
    if (
      'provisioningMode' in service &&
      service.provisioningMode === 'container' &&
      'hostPort' in service &&
      service.hostPort
    ) {
      return `http://${service.ipAddress}:${service.hostPort}`;
    }

    // Check outputs for port info
    if (outputs) {
      for (const key of ['api_addr', 'web_url', 'url']) {
        const val = outputs[key];
        if (val) {
          const raw =
            typeof val === 'object' && val !== null
              ? (val as Record<string, unknown>).value
              : String(val);
          if (typeof raw === 'string' && raw.startsWith('http')) {
            // Extract port from output URL and apply to IP
            try {
              const parsed = new URL(raw);
              // Skip if the URL points to a public domain (not internal IP)
              if (!parsed.hostname.match(/^(\d+\.){3}\d+$/)) continue;
              return raw;
            } catch {
              continue;
            }
          }
        }
      }
    }
    return `http://${service.ipAddress}`;
  }

  // Fallback: use output URLs (only internal IPs)
  if (outputs) {
    for (const key of ['api_addr', 'web_url', 'url']) {
      const val = outputs[key];
      if (val) {
        const raw =
          typeof val === 'object' && val !== null
            ? (val as Record<string, unknown>).value
            : String(val);
        if (typeof raw === 'string' && raw.startsWith('http')) return raw;
      }
    }
  }

  return null;
}

/**
 * Traefik HTTP Provider endpoint.
 * Returns dynamic configuration for all RUNNING services.
 * Secured by Bearer token (TRAEFIK_PROVIDER_SECRET) or legacy query param.
 */
traefikRouter.get('/config', async (req, res, next) => {
  try {
    // Authenticate Traefik HTTP provider requests via Bearer token
    const secret = process.env.TRAEFIK_PROVIDER_SECRET;
    if (secret) {
      const authHeader = req.headers.authorization;
      const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;
      if (bearerToken !== secret) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
    }

    const services = await serviceRepository.findMany({
      where: { status: 'RUNNING' },
      select: {
        id: true,
        orgId: true,
        catalogSlug: true,
        name: true,
        ipAddress: true,
        outputs: true,
        config: true,
        provisioningMode: true,
        hostPort: true,
      },
    });

    // Cache org domains to avoid repeated DB queries
    const configService = getConfigService();
    const orgDomainCache = new Map<string, string>();
    const getOrgDomain = async (orgId: string) => {
      if (orgDomainCache.has(orgId)) return orgDomainCache.get(orgId)!;
      const domain = await configService.getOrgDomain(orgId);
      orgDomainCache.set(orgId, domain);
      return domain;
    };

    const routers: Record<string, unknown> = {};
    const traefikServices: Record<string, unknown> = {};
    const tcpRouters: Record<string, unknown> = {};
    const tcpServices: Record<string, unknown> = {};
    const middlewares: Record<string, unknown> = {};
    let needsTransport = false;

    for (const service of services) {
      const routerName = `svc-${service.catalogSlug}`;
      const serviceIdSuffix = service.id.slice(-8);
      const config = service.config as Record<string, unknown> | null;
      const customHostname = config?.hostname as string | undefined;
      const domain = await getOrgDomain(service.orgId);
      const host = customHostname || `${service.catalogSlug}.${domain}`;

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

      // Imported VM: generate routes based on service_type config
      if (service.catalogSlug === 'imported-vm') {
        const importedType = (config?.service_type as string) || 'generic';
        const ip = service.ipAddress;
        if (!ip) continue;

        if (importedType === 'prometheus') {
          traefikServices[`svc-imported-vm-${serviceIdSuffix}-prometheus`] = {
            loadBalancer: { servers: [{ url: `http://${ip}:9090` }] },
          };
          routers[`svc-imported-vm-${serviceIdSuffix}-prometheus`] = {
            rule: `Host(\`prometheus.${domain}\`)`,
            service: `svc-imported-vm-${serviceIdSuffix}-prometheus`,
            entryPoints: ['websecure'],
            tls: {},
          };
          traefikServices[`svc-imported-vm-${serviceIdSuffix}-grafana`] = {
            loadBalancer: { servers: [{ url: `http://${ip}:3000` }] },
          };
          routers[`svc-imported-vm-${serviceIdSuffix}-grafana`] = {
            rule: `Host(\`grafana.${domain}\`)`,
            service: `svc-imported-vm-${serviceIdSuffix}-grafana`,
            entryPoints: ['websecure'],
            tls: {},
          };
        } else if (importedType === 'keycloak') {
          traefikServices[`svc-imported-vm-${serviceIdSuffix}-keycloak`] = {
            loadBalancer: { servers: [{ url: `http://${ip}:8080` }] },
          };
          routers[`svc-imported-vm-${serviceIdSuffix}-keycloak`] = {
            rule: `Host(\`auth.${domain}\`)`,
            service: `svc-imported-vm-${serviceIdSuffix}-keycloak`,
            entryPoints: ['websecure'],
            tls: {},
          };
        } else if (importedType === 'traefik') {
          routers[`svc-imported-vm-${serviceIdSuffix}-traefik`] = {
            rule: `Host(\`traefik.${domain}\`)`,
            service: 'api@internal',
            entryPoints: ['websecure'],
            tls: {},
          };
        } else if (importedType === 'openbao') {
          traefikServices[`svc-imported-vm-${serviceIdSuffix}-openbao`] = {
            loadBalancer: { servers: [{ url: `http://${ip}:8200` }] },
          };
          routers[`svc-imported-vm-${serviceIdSuffix}-openbao`] = {
            rule: `Host(\`openbao.${domain}\`)`,
            service: `svc-imported-vm-${serviceIdSuffix}-openbao`,
            entryPoints: ['websecure'],
            tls: {},
          };
        } else if (importedType === 'minecraft') {
          tcpServices[`svc-imported-vm-${serviceIdSuffix}-minecraft`] = {
            loadBalancer: { servers: [{ address: `${ip}:25565` }] },
          };
          tcpRouters[`svc-imported-vm-${serviceIdSuffix}-minecraft`] = {
            rule: 'HostSNI(`*`)',
            service: `svc-imported-vm-${serviceIdSuffix}-minecraft`,
            entryPoints: ['gaming'],
          };
        } else if (importedType === 'apex-web') {
          const apexServiceName = `svc-imported-vm-${serviceIdSuffix}-apex`;
          traefikServices[apexServiceName] = {
            loadBalancer: { servers: [{ url: `http://${ip}:8080` }] },
          };
          routers[`${apexServiceName}-public`] = {
            rule: `Host(\`apex.${domain}\`) && (Path(\`/\`) || PathPrefix(\`/ords/r/\`) || PathPrefix(\`/ords/apex_public\`) || PathPrefix(\`/i/\`) || PathPrefix(\`/favicon\`))`,
            service: apexServiceName,
            entryPoints: ['websecure'],
            tls: {},
            priority: 20,
          };
          routers[`${apexServiceName}-admin`] = {
            rule: `Host(\`apex-admin.${domain}\`)`,
            service: apexServiceName,
            entryPoints: ['websecure'],
            tls: {},
          };
          routers[`${apexServiceName}-ws`] = {
            rule: `Host(\`apex-ws.${domain}\`)`,
            service: apexServiceName,
            entryPoints: ['websecure'],
            tls: {},
          };
        } else if (importedType === 'custom') {
          const customHost = (config?.custom_hostname as string) || service.catalogSlug;
          const customPort = Number(config?.custom_port) || 80;
          const customServiceName = `svc-imported-vm-${serviceIdSuffix}-custom`;
          traefikServices[customServiceName] = {
            loadBalancer: { servers: [{ url: `http://${ip}:${customPort}` }] },
          };
          routers[customServiceName] = {
            rule: `Host(\`${customHost}.${domain}\`)`,
            service: customServiceName,
            entryPoints: ['websecure'],
            tls: {},
          };
        } else {
          // generic: fallback to IP-only route
          const genericBackend = getServiceBackend(service);
          if (!genericBackend) continue;
          traefikServices[routerName] = { loadBalancer: { servers: [{ url: genericBackend }] } };
          routers[routerName] = {
            rule: `Host(\`${host}\`)`,
            service: routerName,
            entryPoints: ['websecure'],
            tls: {},
          };
        }
        continue;
      }

      // Services that must not be publicly routed (e.g. databases)
      const serviceDef = await getServiceDefinition(service.catalogSlug);
      if (serviceDef?.skipTraefikRouter) continue;

      const backendUrl = getServiceBackend(service);
      if (!backendUrl) continue;

      const lb: Record<string, unknown> = {
        servers: [{ url: backendUrl }],
      };
      // Only skip TLS verify for HTTPS backends (self-signed certs on internal network)
      if (backendUrl.startsWith('https://')) {
        lb.serversTransport = 'internal-tls';
        needsTransport = true;
      }
      traefikServices[routerName] = { loadBalancer: lb };

      if (service.catalogSlug === 'apex') {
        // ORDS/Tomcat listens on 8080 — getServiceBackend() returns a bare
        // http://ip URL, so build the backend explicitly with the port.
        const ip = service.ipAddress;
        if (!ip) continue;

        // Per-service names: the generic routerName is svc-apex for every
        // apex service, which would let multiple apex deployments overwrite
        // each other's routers/backends.
        const apexName = `svc-apex-${serviceIdSuffix}`;
        delete traefikServices[routerName];
        traefikServices[apexName] = { loadBalancer: { servers: [{ url: `http://${ip}:8080` }] } };

        // Admin/workspace hostnames derive from the service host's first
        // label (apex.example.com → apex-admin.example.com).
        const firstDot = host.indexOf('.');
        const adminHost =
          firstDot > 0
            ? `${host.slice(0, firstDot)}-admin${host.slice(firstDot)}`
            : `apex-admin.${domain}`;
        const wsHost =
          firstDot > 0
            ? `${host.slice(0, firstDot)}-ws${host.slice(firstDot)}`
            : `apex-ws.${domain}`;

        // Optional WAF middlewares (rate limit + in-flight cap + security
        // headers), toggled per-service via PATCH /services/:id/apex/waf.
        const waf = config?.waf as
          { enabled?: boolean; average?: number; burst?: number } | undefined;
        let apexMiddlewares: string[] = [];
        if (waf?.enabled) {
          const wafSuffix = serviceIdSuffix;
          middlewares[`apex-ratelimit-${wafSuffix}`] = {
            rateLimit: { average: waf.average ?? 100, burst: waf.burst ?? 50 },
          };
          middlewares[`apex-inflight-${wafSuffix}`] = {
            inFlightReq: { amount: 100 },
          };
          middlewares[`apex-headers-${wafSuffix}`] = {
            headers: {
              stsSeconds: 31536000,
              stsIncludeSubdomains: true,
              frameDeny: true,
              contentTypeNosniff: true,
              referrerPolicy: 'strict-origin-when-cross-origin',
            },
          };
          apexMiddlewares = [
            `apex-ratelimit-${wafSuffix}`,
            `apex-inflight-${wafSuffix}`,
            `apex-headers-${wafSuffix}`,
          ];
        }
        const wafOpts = apexMiddlewares.length > 0 ? { middlewares: apexMiddlewares } : {};

        // Public route: apex.domain — allowlist: only root + public ORDS app paths
        // Everything else (admin, workspace, ords landing) is NOT routed on this subdomain
        routers[apexName] = {
          rule: `Host(\`${host}\`) && (Path(\`/\`) || PathPrefix(\`/ords/r/\`) || PathPrefix(\`/ords/apex_public\`) || PathPrefix(\`/i/\`) || PathPrefix(\`/favicon\`))`,
          service: apexName,
          entryPoints: ['websecure'],
          tls: {},
          priority: 20,
          ...wafOpts,
        };

        // <host>-admin.<domain> → CF Access protected, full access
        routers[`${apexName}-admin`] = {
          rule: `Host(\`${adminHost}\`)`,
          service: apexName,
          entryPoints: ['websecure'],
          tls: {},
          ...wafOpts,
        };

        // <host>-ws.<domain> → CF Access protected, full access
        routers[`${apexName}-ws`] = {
          rule: `Host(\`${wsHost}\`)`,
          service: apexName,
          entryPoints: ['websecure'],
          tls: {},
          ...wafOpts,
        };
      } else if (service.catalogSlug === 'keycloak') {
        // Keycloak: auth.domain → :8080
        const ip = service.ipAddress;
        if (ip) {
          routers[routerName] = {
            rule: `Host(\`${host}\`)`,
            service: routerName,
            entryPoints: ['websecure'],
            tls: {},
          };
          traefikServices[routerName] = {
            loadBalancer: { servers: [{ url: `http://${ip}:8080` }] },
          };
        }
      } else if (service.catalogSlug === 'gitlab-ce') {
        // GitLab CE: web UI on :8080, Container Registry on :5050.
        // Registry uses a separate host label derived from config.registry_hostname.
        const ip = service.ipAddress;
        if (ip) {
          routers[routerName] = {
            rule: `Host(\`${host}\`)`,
            service: routerName,
            entryPoints: ['websecure'],
            tls: {},
          };
          traefikServices[routerName] = {
            loadBalancer: { servers: [{ url: `http://${ip}:8080` }] },
          };

          const registryHost =
            (config?.registry_hostname as string | undefined) || `registry.gitlab.${domain}`;
          const registryRouterName = `svc-gitlab-ce-${serviceIdSuffix}-registry`;
          routers[registryRouterName] = {
            rule: `Host(\`${registryHost}\`)`,
            service: registryRouterName,
            entryPoints: ['websecure'],
            tls: {},
          };
          traefikServices[registryRouterName] = {
            loadBalancer: { servers: [{ url: `http://${ip}:5050` }] },
          };
        }
      } else if (service.catalogSlug === 'prometheus') {
        // Prometheus stack: prometheus.domain → :9090, grafana.domain → :3000
        const ip = service.ipAddress;
        if (ip) {
          routers[routerName] = {
            rule: `Host(\`${host}\`)`,
            service: routerName,
            entryPoints: ['websecure'],
            tls: {},
          };
          traefikServices[routerName] = {
            loadBalancer: { servers: [{ url: `http://${ip}:9090` }] },
          };

          routers[`svc-grafana`] = {
            rule: `Host(\`grafana.${domain}\`)`,
            service: `svc-grafana`,
            entryPoints: ['websecure'],
            tls: {},
          };
          traefikServices[`svc-grafana`] = {
            loadBalancer: { servers: [{ url: `http://${ip}:3000` }] },
          };
        }
      } else if (service.catalogSlug === 'app') {
        // Git-deployed apps: backend is the docker host on the allocated
        // port (outputs.app_port_host); the public hostname lives in
        // config.hostname (computed at first deploy).
        const appOutputs = (service.outputs ?? {}) as Record<string, unknown>;
        const appPort = appOutputs.app_port_host as number | undefined;
        if (appPort && service.ipAddress) {
          const appName = `svc-app-${serviceIdSuffix}`;
          delete traefikServices[routerName];
          traefikServices[appName] = {
            loadBalancer: { servers: [{ url: `http://${service.ipAddress}:${appPort}` }] },
          };
          routers[appName] = {
            rule: `Host(\`${host}\`)`,
            service: appName,
            entryPoints: ['websecure'],
            tls: {},
          };
        }
      } else {
        routers[routerName] = {
          rule: `Host(\`${host}\`)`,
          service: routerName,
          entryPoints: ['websecure'],
          tls: {},
        };
      }
    }

    // Build response — only include non-empty sections
    const http: Record<string, unknown> = {};

    if (Object.keys(routers).length > 0) {
      http.routers = routers;
    }

    if (Object.keys(middlewares).length > 0) {
      http.middlewares = middlewares;
    }

    if (Object.keys(traefikServices).length > 0) {
      http.services = traefikServices;

      // Only include serversTransport when HTTPS backends exist
      if (needsTransport) {
        http.serversTransports = {
          'internal-tls': {
            insecureSkipVerify: true,
          },
        };
      }
    }

    const tcp: Record<string, unknown> = {};
    if (Object.keys(tcpRouters).length > 0) {
      tcp.routers = tcpRouters;
    }
    if (Object.keys(tcpServices).length > 0) {
      tcp.services = tcpServices;
    }

    const response: Record<string, unknown> = { http };
    if (Object.keys(tcp).length > 0) {
      response.tcp = tcp;
    }

    res.json(response);
  } catch (err) {
    next(err);
  }
});
