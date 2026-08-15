#!/usr/bin/env node
/**
 * Pin well-known base images used in the service catalogue from :latest to
 * explicit version tags. This is a one-off remediation helper for F-P4-001.
 *
 * Run from repo root:
 *   node scripts/pin-common-base-images.mjs
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const servicesDir = path.join(root, 'packages', 'services');

const PIN_MAP = [
  // Exact image suffix -> pinned tag
  { suffix: 'alpine:latest', replacement: 'alpine:3.21' },
  { suffix: 'nginx:latest', replacement: 'nginx:1.27' },
  { suffix: 'mariadb:latest', replacement: 'mariadb:11.4' },
  { suffix: 'mysql:latest', replacement: 'mysql:8.4' },
  { suffix: 'memcached:latest', replacement: 'memcached:1.6' },
  { suffix: 'postgres:latest', replacement: 'postgres:16' },
];

async function findComposeFiles(dir) {
  const files = [];
  async function walk(current) {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && (entry.name === 'compose.yaml' || entry.name === 'compose.yml')) {
        files.push(full);
      }
    }
  }
  await walk(dir);
  return files;
}

async function main() {
  const files = await findComposeFiles(servicesDir);
  let total = 0;
  for (const file of files) {
    const original = await fs.readFile(file, 'utf-8');
    let updated = original;
    for (const { suffix, replacement } of PIN_MAP) {
      const re = new RegExp(`(image:\\s*.*)${suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g');
      updated = updated.replace(re, `$1${replacement}`);
    }
    if (updated !== original) {
      await fs.writeFile(file, updated, 'utf-8');
      const changed = original.split('\n').length;
      console.log(`Pinned ${path.relative(root, file)}`);
      total++;
    }
  }
  console.log(`\nUpdated ${total} compose file(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
