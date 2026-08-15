#!/usr/bin/env node
/* global console, process */
/* eslint-disable no-console */
/**
 * Check the web initial bundle against a gzipped budget (F-P7-007).
 *
 * The initial bundle is the main `index-*.js` entry chunk emitted by Vite.
 * Dynamic route chunks are excluded because they are loaded on demand.
 */

import { globSync } from 'fs';
import { readFileSync } from 'fs';
import { gzipSync } from 'zlib';

const BUDGET_KB = 500;
const BUDGET_BYTES = BUDGET_KB * 1024;

const files = globSync('apps/web/dist/assets/index-*.js');
if (files.length === 0) {
  console.error('No apps/web/dist/assets/index-*.js bundle found. Run pnpm build first.');
  process.exit(1);
}

const bundlePath = files[0];
const bytes = gzipSync(readFileSync(bundlePath)).length;
const kb = (bytes / 1024).toFixed(1);

if (bytes > BUDGET_BYTES) {
  console.error(
    `Bundle budget exceeded: ${bundlePath} is ${kb} KB gzipped (limit ${BUDGET_KB} KB)`
  );
  process.exit(1);
}

console.log(`Bundle budget OK: ${bundlePath} is ${kb} KB gzipped (limit ${BUDGET_KB} KB)`);
