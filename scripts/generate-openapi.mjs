#!/usr/bin/env node
/* global console, process */
/* eslint-disable no-console */
/**
 * Generate / update apps/api/src/openapi.json from Express route definitions.
 *
 * This is intentionally conservative: it preserves existing hand-written
 * operation details and only adds stub entries for routes that are missing
 * from the spec. The goal is to keep the OpenAPI document complete relative
 * to implemented routes (F-P5-003).
 */

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'fs';
import { join, dirname, basename, relative } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const routesDir = join(repoRoot, 'apps', 'api', 'src', 'routes');
const openapiPath = join(repoRoot, 'apps', 'api', 'src', 'openapi.json');

// Top-level router -> URL prefix mapping, derived from src/index.ts.
const topLevelPrefix = {
  'health.ts': '/health',
  'metrics.ts': '/metrics',
  'auth/index.ts': '/api/auth',
  'users.ts': '/api/users',
  'orgs.ts': '/api/orgs',
  'providers.ts': '/api/providers',
  'servers.ts': '/api/servers',
  'services/index.ts': '/api/services',
  'catalog.ts': '/api/catalog',
  'jobs.ts': '/api/jobs',
  'settings.ts': '/api/settings',
  'audit.ts': '/api/audit',
  'events.ts': '/api/events',
  'mfa.ts': '/api/mfa',
  'invites.ts': '/api/invites',
  'sso.ts': '/api/sso',
  'api-keys.ts': '/api/api-keys',
  'billing.ts': '/api/billing',
  'backups.ts': '/api/backups',
  'monitoring.ts': '/api/monitoring',
  'dr.ts': '/api/dr',
  'network.ts': '/api/network',
  'cloudflare.ts': '/api/cloudflare',
  'dns.ts': '/api/dns',
  'support.ts': '/api/support',
  'secret-rotation.ts': '/api',
  'platform-secrets.ts': '/api/settings/platform-secrets',
  'unified-secrets.ts': '/api/settings/unified-secrets',
  'traefik.ts': '/api/traefik',
  'webhooks.ts': '/api/webhooks',
  'webhook-subscriptions.ts': '/api/webhook-subscriptions',
  'setup.ts': '/api/setup',
  'legal.ts': '/api/legal',
  'docs.ts': '/api',
};

const methodOrder = ['get', 'post', 'put', 'patch', 'delete'];

function discoverRouteFiles(dir, prefix = '') {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      files.push(...discoverRouteFiles(join(dir, entry.name), `${prefix}${entry.name}/`));
    } else if (
      entry.name.endsWith('.ts') &&
      entry.name !== 'index.ts' &&
      !entry.name.endsWith('.test.ts')
    ) {
      files.push(`${prefix}${entry.name}`);
    } else if (entry.name === 'index.ts' && prefix !== '') {
      // nested index files (auth/index.ts, services/index.ts) are not route files themselves
      // but we still want to skip them from direct scanning.
    }
  }
  return files;
}

function getPrefix(relativePath) {
  if (relativePath.startsWith('auth/')) return '/api/auth';
  if (relativePath.startsWith('services/')) return '/api/services';
  if (topLevelPrefix[relativePath]) return topLevelPrefix[relativePath];
  return null;
}

function extractRoutes(filePath) {
  const content = readFileSync(filePath, 'utf-8');
  const routes = [];
  const regex = /(\w+)Router\.(get|post|put|patch|delete)\s*\(\s*['"]([^'"]+)['"]/g;
  let match;
  while ((match = regex.exec(content))) {
    routes.push({ method: match[2], path: match[3] });
  }
  return routes;
}

function normalizePath(prefix, routePath) {
  if (routePath === '/') routePath = '';
  const combined = `${prefix}/${routePath}`.replace(/\/+/g, '/');
  return combined || '/';
}

function stubOperation(method, path) {
  const tag = path.split('/').filter(Boolean)[0] || 'api';
  return {
    summary: `${method.toUpperCase()} ${path}`,
    tags: [tag],
    responses: {
      200: { description: 'Success' },
    },
  };
}

function main() {
  const spec = JSON.parse(readFileSync(openapiPath, 'utf-8'));
  const routeFiles = discoverRouteFiles(routesDir);

  const discovered = new Map(); // openapiPath -> { get: [...], post: [...] }

  for (const rel of routeFiles) {
    const prefix = getPrefix(rel);
    if (!prefix) {
      console.log(`SKIP ${rel}: no prefix mapping`);
      continue;
    }
    const filePath = join(routesDir, rel);
    const routes = extractRoutes(filePath);
    for (const { method, path } of routes) {
      const fullPath = normalizePath(prefix, path);
      if (!discovered.has(fullPath)) discovered.set(fullPath, new Set());
      discovered.get(fullPath).add(method);
    }
  }

  let added = 0;
  for (const [path, methods] of discovered) {
    const openApiPath = path.replace(/:([^/]+)/g, '{$1}');
    if (!spec.paths[openApiPath]) spec.paths[openApiPath] = {};
    const entry = spec.paths[openApiPath];
    for (const method of methods) {
      if (entry[method]) continue; // preserve existing
      entry[method] = stubOperation(method, openApiPath);
      added++;
    }
  }

  // Sort paths for stable output. Use plain byte order — localeCompare is
  // ICU/locale-dependent (Node alpine ships small-icu), which made the
  // generated spec differ between developer machines and CI.
  spec.paths = Object.fromEntries(
    Object.entries(spec.paths).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );

  writeFileSync(openapiPath, JSON.stringify(spec, null, 2) + '\n');
  console.log(`Added ${added} missing operation(s).`);
  console.log(`Total paths in spec: ${Object.keys(spec.paths).length}`);
}

main();
