import { logger } from '../lib/logger.js';
import { readFile, stat } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { parse as parseYaml } from 'yaml';
import { validateServiceDefinition, validateCatalog } from './catalog-schema.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const SERVICES_DIR =
  process.env.SERVICES_DIR || join(__dirname, '../../../../packages/services');
const APPLICATIONS_DIR =
  process.env.APPLICATIONS_DIR || join(__dirname, '../../../../packages/applications');

export interface ServiceVariable {
  name: string;
  type:
    | 'string'
    | 'number'
    | 'boolean'
    | 'password'
    | 'select'
    | 'multiselect'
    | 'searchable-multiselect'
    | 'textarea';
  default?: any;
  required?: boolean;
  label: string;
  description?: string;
  options?: { value: string; label: string }[];
  // For searchable-multiselect: which remote API to query
  source?: 'spiget' | 'modrinth';
  // For unified searches that route picks to multiple underlying form keys
  // based on the picked item's source. Each key maps to the variable name
  // that should receive that source's selected IDs.
  targets?: Record<string, string>;
  generate?: boolean;
  generateLength?: number;
  // showWhen.value can be a single value or an array — when array, the field
  // matches if its current value is included in the list.
  showWhen?: { field: string; value: string | boolean | number | (string | boolean | number)[] };
}

export interface ServicePort {
  port: number;
  protocol: 'tcp' | 'udp';
  description: string;
}

export type ServiceTier = 'FREE' | 'PRO' | 'ENTERPRISE';

export interface ServiceDefinition {
  slug: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  icon: string;
  category: string;

  // Provider compatibility — which provider types can run this service
  providers?: ('PROXMOX' | 'HETZNER' | 'DIGITALOCEAN' | 'AWS' | 'BARE_METAL')[];

  // Billing tier (which plan is required to deploy this)
  tier?: ServiceTier;

  docs?: {
    url?: string;
    setup?: string;
  };
  resources: {
    minCores: number;
    minMemoryMB: number;
    minDiskGB: number;
    recommendedCores: number;
    recommendedMemoryMB: number;
    recommendedDiskGB: number;
  };
  dependencies: string[];
  dependents: string[];
  ports: ServicePort[];
  // If true, the orchestrator will not create a Cloudflare DNS record or
  // tunnel ingress rule for this service. Use for services that handle
  // their own external access (game servers via playit.gg, services
  // exposed through other tunnels, etc.).
  skipCloudflareDns?: boolean;
  // If true, no Traefik router is emitted for this service — for services
  // that must not be publicly reachable (databases and other internal-only
  // workloads).
  skipTraefikRouter?: boolean;
  variables: ServiceVariable[];
  terraform?: {
    module: string;
    injectOrchestratorUrl?: boolean;
    variableMapping: Record<string, string>;
    outputs: { name: string; label: string }[];
  };
  postDeploy?: Array<
    | { type: 'ssh'; command: string; saveAs: string }
    | { type: 'wait'; seconds: number; description?: string }
    | { type: 'http'; method: string; url: string; expectStatus?: number }
  >;
  // OpenBao Agent template registration. The deploy engine reads this list
  // when installOpenBaoAgent runs and registers each entry as a `template`
  // stanza in the agent's agent.hcl. The agent then renders each entry on
  // first launch and re-renders whenever the underlying KV secret changes,
  // so application code (PL/SQL, etc.) can read fresh secret values from
  // a local file without ever talking to OpenBao itself.
  //
  // The KV path is auto-derived: secret/data/services/<slug>/<service-id>.
  // Each `field` is one key inside that secret object (e.g. `gemini_api_key`).
  // `vmRole` matches the per-VM ephemeral key prefix used by the deploy
  // engine (db | web | proxy | app), so a multi-VM service can render
  // different secrets on different VMs.
  openbaoAgentTemplates?: Array<{
    vmRole: 'db' | 'web' | 'proxy' | 'app';
    name: string;
    field: string;
    destination: string;
    perms?: string;
  }>;
  healthCheck?: {
    type: 'http' | 'tcp';
    path?: string;
    port: number;
    interval: number;
    timeout: number;
  };
}

export interface CatalogCategory {
  slug: string;
  name: string;
  description: string;
  order: number;
}

export interface Catalog {
  version: string;
  categories: CatalogCategory[];
  services: {
    slug: string;
    path: string;
    featured: boolean;
  }[];
}

let catalogCache: Catalog | null = null;
let catalogCacheMtime = 0;
let serviceCache: Map<string, ServiceDefinition> = new Map();
let serviceCacheMtimes: Map<string, number> = new Map();
let applicationsCatalogCache: Catalog | null = null;
let applicationsCatalogCacheMtime = 0;
let applicationCache: Map<string, ServiceDefinition> = new Map();
let applicationCacheMtimes: Map<string, number> = new Map();

async function getMtime(filePath: string): Promise<number> {
  try {
    const s = await stat(filePath);
    return s.mtimeMs;
  } catch {
    return 0;
  }
}

function clearAllCatalogCaches() {
  catalogCache = null;
  catalogCacheMtime = 0;
  serviceCache.clear();
  serviceCacheMtimes.clear();
  applicationsCatalogCache = null;
  applicationsCatalogCacheMtime = 0;
  applicationCache.clear();
  applicationCacheMtimes.clear();
}

export async function loadCatalog(): Promise<Catalog> {
  const catalogPath = join(SERVICES_DIR, 'catalog.yaml');
  const mtime = await getMtime(catalogPath);

  if (catalogCache && mtime <= catalogCacheMtime) {
    return catalogCache;
  }

  // Catalog changed — drop derived service cache too because services may have been added/removed.
  if (mtime > catalogCacheMtime) {
    serviceCache.clear();
    serviceCacheMtimes.clear();
  }

  try {
    const content = await readFile(catalogPath, 'utf-8');
    const raw = parseYaml(content);
    catalogCache = validateCatalog(raw);
    catalogCacheMtime = mtime;
    return catalogCache;
  } catch (err) {
    // Log validation errors but don't crash — return empty catalog
    if (err instanceof Error && err.name === 'ZodError') {
      logger.error(
        'Invalid services catalog.yaml:',
        (err as any).issues?.map((e: any) => `${e.path.join('.')}: ${e.message}`).join(', ')
      );
    }
    return {
      version: '1.0',
      categories: [],
      services: [],
    };
  }
}

export async function loadApplicationsCatalog(): Promise<Catalog> {
  const catalogPath = join(APPLICATIONS_DIR, 'catalog.yaml');
  const mtime = await getMtime(catalogPath);

  if (applicationsCatalogCache && mtime <= applicationsCatalogCacheMtime) {
    return applicationsCatalogCache;
  }

  if (mtime > applicationsCatalogCacheMtime) {
    applicationCache.clear();
    applicationCacheMtimes.clear();
  }

  try {
    const content = await readFile(catalogPath, 'utf-8');
    const raw = parseYaml(content);
    applicationsCatalogCache = validateCatalog(raw);
    applicationsCatalogCacheMtime = mtime;
    return applicationsCatalogCache;
  } catch (err) {
    // Log validation errors but don't crash — return empty catalog
    if (err instanceof Error && err.name === 'ZodError') {
      logger.error(
        'Invalid applications catalog.yaml:',
        (err as any).issues?.map((e: any) => `${e.path.join('.')}: ${e.message}`).join(', ')
      );
    }
    return {
      version: '1.0',
      categories: [],
      services: [],
    };
  }
}

export async function getServiceDefinition(slug: string): Promise<ServiceDefinition | null> {
  const servicePath = join(SERVICES_DIR, slug, 'service.yaml');
  const serviceMtime = await getMtime(servicePath);
  const cachedServiceMtime = serviceCacheMtimes.get(slug);
  if (
    serviceCache.has(slug) &&
    cachedServiceMtime !== undefined &&
    serviceMtime <= cachedServiceMtime
  ) {
    return serviceCache.get(slug)!;
  }

  const appPath = join(APPLICATIONS_DIR, slug, 'service.yaml');
  const appMtime = await getMtime(appPath);
  const cachedAppMtime = applicationCacheMtimes.get(slug);
  if (applicationCache.has(slug) && cachedAppMtime !== undefined && appMtime <= cachedAppMtime) {
    return applicationCache.get(slug)!;
  }

  // Try services directory first
  try {
    const content = await readFile(servicePath, 'utf-8');
    const raw = parseYaml(content);
    const service = validateServiceDefinition(raw);
    serviceCache.set(slug, service);
    serviceCacheMtimes.set(slug, serviceMtime);
    return service;
  } catch (err) {
    if (err instanceof Error && err.name === 'ZodError') {
      logger.error(
        `Invalid service definition for "${slug}" (services):`,
        (err as any).issues?.map((e: any) => `${e.path.join('.')}: ${e.message}`).join(', ')
      );
    }
    // Not found in services — try applications
  }

  // Fallback to applications directory
  try {
    const content = await readFile(appPath, 'utf-8');
    const raw = parseYaml(content);
    const service = validateServiceDefinition(raw);
    applicationCache.set(slug, service);
    applicationCacheMtimes.set(slug, appMtime);
    return service;
  } catch (err) {
    if (err instanceof Error && err.name === 'ZodError') {
      logger.error(
        `Invalid service definition for "${slug}" (applications):`,
        (err as any).issues?.map((e: any) => `${e.path.join('.')}: ${e.message}`).join(', ')
      );
    }
    return null;
  }
}

export async function getFullCatalog(): Promise<{
  categories: CatalogCategory[];
  services: (ServiceDefinition & { featured: boolean })[];
}> {
  const catalog = await loadCatalog();

  const services = await Promise.all(
    catalog.services.map(async (s) => {
      const def = await getServiceDefinition(s.slug);
      return def ? { ...def, featured: s.featured } : null;
    })
  );

  return {
    categories: catalog.categories,
    services: services.filter(Boolean) as (ServiceDefinition & {
      featured: boolean;
    })[],
  };
}

export async function getFullApplicationsCatalog(): Promise<{
  categories: CatalogCategory[];
  services: (ServiceDefinition & { featured: boolean })[];
}> {
  const catalog = await loadApplicationsCatalog();

  const services = await Promise.all(
    catalog.services.map(async (s) => {
      const def = await getServiceDefinition(s.slug);
      return def ? { ...def, featured: s.featured } : null;
    })
  );

  return {
    categories: catalog.categories,
    services: services.filter(Boolean) as (ServiceDefinition & {
      featured: boolean;
    })[],
  };
}

// Clear cache (useful for development and admin reload endpoint)
export function clearCatalogCache() {
  clearAllCatalogCaches();
}
