#!/usr/bin/env node
/**
 * Import Coolify service templates into the homelab orchestrator catalog.
 *
 * Reads:
 *   /tmp/coolify-templates/templates/service-templates.json
 * Generates:
 *   packages/services/coolify-<slug>/service.yaml
 * Updates:
 *   packages/services/catalog.yaml
 */

import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SERVICES_DIR = join(ROOT, 'packages/services');
const COOLIFY_JSON = '/tmp/coolify-templates/templates/service-templates.json';
const CATALOG_FILE = join(SERVICES_DIR, 'catalog.yaml');

// Existing service slugs we must not overwrite.
const EXISTING_SLUGS = new Set(
  (await readFile(CATALOG_FILE, 'utf-8'))
    .split('\n')
    .filter((l) => l.trim().startsWith('- slug:'))
    .map((l) => l.replace(/.*- slug:\s*/, '').trim())
);

const CATEGORY_MAP = {
  ai: 'ai',
  analytics: 'analytics',
  api: 'development',
  authentication: 'security',
  automation: 'automation',
  backend: 'development',
  'ci/cd': 'development',
  cms: 'apps',
  communication: 'apps',
  database: 'databases',
  'dev tools': 'development',
  development: 'development',
  documentation: 'apps',
  email: 'apps',
  family: 'apps',
  finance: 'apps',
  games: 'gaming',
  git: 'development',
  health: 'apps',
  helpdesk: 'apps',
  mcp: 'development',
  media: 'apps',
  messaging: 'apps',
  monitoring: 'monitoring',
  networking: 'networking',
  other: 'apps',
  productivity: 'apps',
  proxy: 'networking',
  rss: 'apps',
  search: 'development',
  security: 'security',
  storage: 'storage',
  vpn: 'networking',
};

const CATEGORY_ICONS = {
  ai: 'brain',
  analytics: 'bar-chart-3',
  automation: 'workflow',
  databases: 'database',
  development: 'code-2',
  gaming: 'gamepad-2',
  monitoring: 'activity',
  networking: 'network',
  security: 'shield',
  storage: 'hard-drive',
  apps: 'app-window',
};

function humanize(slug) {
  return slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function extractVersion(image) {
  if (!image) return 'latest';
  const tag = image.split(':').pop();
  // Strip registry port/path noise; take last colon-delimited segment.
  if (!tag || tag.includes('/')) return 'latest';
  return tag;
}

function extractVariables(envInput) {
  const vars = [];
  const seen = new Set();
  if (!envInput) return vars;

  const entries = Array.isArray(envInput)
    ? envInput
    : Object.entries(envInput).map(([k, v]) => `${k}=${v}`);

  for (const entry of entries) {
    if (typeof entry !== 'string') continue;
    // Match ${VAR} and ${VAR:-default}
    const matches = entry.matchAll(/\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/g);
    for (const m of matches) {
      const name = m[1];
      const defaultValue = m[2];
      if (seen.has(name)) continue;
      seen.add(name);

      const isPassword =
        name.includes('PASSWORD') ||
        name.includes('SECRET') ||
        name.includes('KEY') ||
        name.includes('TOKEN');
      const variable = {
        name,
        label: humanize(name.replace(/^SERVICE_/, '').replace(/_/g, '-')).replace(
          /F Q D N/g,
          'FQDN'
        ),
        type: isPassword ? 'password' : 'string',
        required: false,
      };
      if (isPassword) {
        variable.generate = true;
        variable.generateLength = 32;
      } else if (defaultValue !== undefined) {
        variable.default = defaultValue;
      }
      vars.push(variable);
    }
  }
  return vars;
}

function extractHealthCheck(service) {
  const hc = service.healthcheck;
  if (!hc) return undefined;
  const test = Array.isArray(hc.test) ? hc.test.join(' ') : hc.test;
  if (!test) return undefined;

  // Prefer an HTTP probe if the test curls localhost.
  const httpMatch = test.match(/curl\s+[^\s]*\s+.*http:\/\/localhost:(\d+)([^\s]*)/i);
  if (httpMatch) {
    return {
      type: 'http',
      port: parseInt(httpMatch[1], 10),
      path: httpMatch[2] || '/',
      interval: parseInt(hc.interval, 10) || 30,
      timeout: parseInt(hc.timeout, 10) || 5,
    };
  }

  const tcpMatch = test.match(/localhost:(\d+)/);
  if (tcpMatch) {
    return {
      type: 'tcp',
      port: parseInt(tcpMatch[1], 10),
      interval: parseInt(hc.interval, 10) || 30,
      timeout: parseInt(hc.timeout, 10) || 5,
    };
  }
  return undefined;
}

function isValidPort(portNum) {
  return Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
}

function extractPorts(service, defaultPort) {
  const ports = [];
  const seen = new Set();

  // Explicit published ports.
  if (service.ports) {
    for (const p of service.ports) {
      const portStr = typeof p === 'string' ? p.split(':').pop() : String(p);
      const portNum = parseInt(portStr, 10);
      if (isValidPort(portNum) && !seen.has(portNum)) {
        seen.add(portNum);
        ports.push({ port: portNum, protocol: 'tcp', description: `Container port ${portNum}` });
      }
    }
  }

  // Default/exposed port from metadata or healthcheck.
  const candidate = defaultPort || service.expose;
  if (candidate) {
    const portNum = parseInt(candidate, 10);
    if (isValidPort(portNum) && !seen.has(portNum)) {
      seen.add(portNum);
      ports.push({ port: portNum, protocol: 'tcp', description: `Application port ${portNum}` });
    }
  }

  return ports;
}

function pickPrimaryService(compose) {
  const services = compose?.services;
  if (!services || typeof services !== 'object') return null;
  const names = Object.keys(services);
  if (names.length === 0) return null;
  // Heuristic: prefer a service whose name matches the slug or that does not
  // look like a sidecar database/cache.
  const sidecar = new Set([
    'postgres',
    'postgresql',
    'mysql',
    'mariadb',
    'redis',
    'mongodb',
    'mongo',
    'elasticsearch',
    'memcached',
  ]);
  const primary = names.find((n) => !sidecar.has(n.toLowerCase())) || names[0];
  return { name: primary, config: services[primary] };
}

async function main() {
  const raw = await readFile(COOLIFY_JSON, 'utf-8');
  const templates = JSON.parse(raw);

  const categories = new Map();
  const newServices = [];
  let skipped = 0;
  let generated = 0;

  for (const [slug, data] of Object.entries(templates)) {
    if (typeof data !== 'object' || !data.compose) continue;

    const targetSlug = `coolify-${slug}`.toLowerCase();
    if (EXISTING_SLUGS.has(targetSlug)) {
      skipped++;
      continue;
    }

    let compose;
    try {
      compose = parseYaml(Buffer.from(data.compose, 'base64').toString('utf-8'));
    } catch (e) {
      console.warn(`Skipping ${slug}: invalid compose YAML (${e.message})`);
      skipped++;
      continue;
    }

    const primary = pickPrimaryService(compose);
    if (!primary) {
      console.warn(`Skipping ${slug}: no services in compose`);
      skipped++;
      continue;
    }

    const categoryKey = (data.category || 'other').toLowerCase();
    const category = CATEGORY_MAP[categoryKey] || 'apps';
    categories.set(category, categoryKey);

    const version = extractVersion(primary.config.image);
    const variables = extractVariables(primary.config.environment);
    const ports = extractPorts(primary.config, data.port);
    const healthCheck = extractHealthCheck(primary.config);

    // Add FQDN variable if the compose references it.
    const envEntries = Array.isArray(primary.config.environment)
      ? primary.config.environment
      : Object.entries(primary.config.environment || {}).map(([k, v]) => `${k}=${v}`);
    if (
      envEntries.some((e) => typeof e === 'string' && e.includes('SERVICE_FQDN')) &&
      !variables.find((v) => v.name === 'SERVICE_FQDN')
    ) {
      variables.unshift({
        name: 'SERVICE_FQDN',
        label: 'Service Domain',
        type: 'string',
        required: false,
        default: '',
      });
    }

    const serviceYaml = {
      slug: targetSlug,
      name: humanize(slug),
      displayName: humanize(slug),
      description: data.slogan || `${humanize(slug)} service`,
      version,
      icon: CATEGORY_ICONS[category] || 'box',
      category,
      tags: (data.tags || []).slice(0, 5),
      docs: {
        url: data.documentation || '',
      },
      resources: {
        minCores: 1,
        minMemoryMB: 1024,
        minDiskGB: 20,
        recommendedCores: 2,
        recommendedMemoryMB: 2048,
        recommendedDiskGB: 40,
      },
      dependencies: [],
      dependents: [],
      ports,
      skipCloudflareDns: false,
      skipTraefikRouter: false,
      variables,
      terraform: {
        module: 'file:///app/packages/services/container-service/terraform',
        injectOrchestratorUrl: false,
        variableMapping: {
          service_name: 'slug',
          compose_yaml_base64: 'compose_yaml_base64',
          environment_base64: 'environment_base64',
          operator_ssh_public_key: 'operator_ssh_public_key',
        },
        outputs: [
          { name: 'vm_ip', label: 'VM IP Address' },
          { name: 'vm_id', label: 'VM ID' },
        ],
      },
      healthCheck,
    };

    const dir = join(SERVICES_DIR, targetSlug);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'service.yaml'), stringifyYaml(serviceYaml));

    // Keep the original compose next to service.yaml for debugging / overrides.
    await writeFile(join(dir, 'compose.yaml'), stringifyYaml(compose));

    newServices.push({ slug: targetSlug, category });
    generated++;
  }

  // Update catalog.yaml
  const catalog = parseYaml(await readFile(CATALOG_FILE, 'utf-8'));
  const existingCategorySlugs = new Set(catalog.categories.map((c) => c.slug));

  for (const [category, coolifyName] of categories) {
    if (existingCategorySlugs.has(category)) continue;
    catalog.categories.push({
      slug: category,
      name: humanize(coolifyName),
      description: `${humanize(coolifyName)} services from Coolify`,
      order: catalog.categories.length + 1,
    });
  }

  for (const svc of newServices) {
    catalog.services.push({ slug: svc.slug, path: `./${svc.slug}`, featured: false });
  }

  await writeFile(CATALOG_FILE, stringifyYaml(catalog));

  console.log(`Generated ${generated} services, skipped ${skipped}.`);
  console.log(`Categories added: ${categories.size}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
