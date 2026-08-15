#!/usr/bin/env node
/* global console, process */
/* eslint-disable no-console */
/**
 * License allow-list check for the generated SBOM (F-P4-006).
 *
 * Reads sbom.json (CycloneDX) and fails if any dependency uses a license
 * outside the allow-list or inside the deny-list. Prints a summary of
 * detected licenses and any violations.
 */

import { readFileSync, existsSync } from 'fs';

const SBOM_PATH = process.argv[2] || 'sbom.json';

const ALLOW_LIST = new Set(
  (
    process.env.LICENSE_ALLOW_LIST ||
    'MIT,MIT-0,Apache-2.0,BSD-2-Clause,BSD-3-Clause,ISC,0BSD,Unlicense,Python-2.0,BlueOak-1.0.0,MPL-2.0,CC0-1.0,CC-BY-3.0'
  )
    .split(',')
    .map((l) => l.trim().toLowerCase())
);

const DENY_LIST = new Set(
  (process.env.LICENSE_DENY_LIST || 'GPL-2.0,GPL-3.0,AGPL-3.0,LGPL-2.1,LGPL-3.0,SSPL-1.0')
    .split(',')
    .map((l) => l.trim().toLowerCase())
);

function normalizeLicense(license) {
  if (!license) return null;
  if (typeof license === 'string') return license.trim().toLowerCase();
  if (license.id) return license.id.trim().toLowerCase();
  if (license.name) return license.name.trim().toLowerCase();
  return null;
}

function extractLicenses(component) {
  const licenses = [];
  if (!component.licenses) return licenses;
  for (const entry of component.licenses) {
    if (entry.license) {
      const normalized = normalizeLicense(entry.license);
      if (normalized) licenses.push(normalized);
    }
  }
  return licenses;
}

if (!existsSync(SBOM_PATH)) {
  console.error(`SBOM not found: ${SBOM_PATH}. Run "pnpm run sbom" first.`);
  process.exit(1);
}

const sbom = JSON.parse(readFileSync(SBOM_PATH, 'utf-8'));
const components = sbom.components || [];

const violations = [];
const unknown = [];
const licenseCounts = new Map();

for (const component of components) {
  const licenses = extractLicenses(component);
  if (licenses.length === 0) {
    unknown.push(component.name || component.purl || 'unknown');
    continue;
  }
  for (const license of licenses) {
    licenseCounts.set(license, (licenseCounts.get(license) || 0) + 1);
    if (DENY_LIST.has(license)) {
      violations.push({ component: component.name || component.purl, license });
    } else if (!ALLOW_LIST.has(license)) {
      violations.push({ component: component.name || component.purl, license, unknown: true });
    }
  }
}

console.log('License summary:');
for (const [license, count] of [...licenseCounts.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${license}: ${count}`);
}

if (unknown.length > 0) {
  console.warn(`\n${unknown.length} component(s) with unknown/missing licenses:`);
  for (const name of unknown.slice(0, 10)) {
    console.warn(`  - ${name}`);
  }
}

if (violations.length > 0) {
  console.error(`\n${violations.length} license violation(s):`);
  for (const v of violations) {
    console.error(
      `  - ${v.component}: ${v.license}${v.unknown ? ' (not in allow-list)' : ' (deny-listed)'}`
    );
  }
  process.exit(1);
}

console.log('\nAll detected licenses are within the allow-list.');
