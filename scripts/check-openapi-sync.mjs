#!/usr/bin/env node
/* global console, process */
/* eslint-disable no-console */
/**
 * CI check: ensure apps/api/src/openapi.json is in sync with the route files.
 * Runs the generator and fails if the committed spec differs.
 */

import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');

const result = spawnSync('node', [join(__dirname, 'generate-openapi.mjs')], {
  cwd: repoRoot,
  encoding: 'utf-8',
});

if (result.status !== 0) {
  console.error('OpenAPI generator failed:', result.stderr);
  process.exit(1);
}

const diff = spawnSync('git', ['diff', '--exit-code', 'apps/api/src/openapi.json'], {
  cwd: repoRoot,
  encoding: 'utf-8',
});

if (diff.status !== 0) {
  console.error('FAIL: apps/api/src/openapi.json is out of sync with route definitions.');
  console.error('Run `node scripts/generate-openapi.mjs` and commit the result.');
  // A null status means git could not be spawned at all (e.g. not installed
  // in the job image) — say so explicitly instead of looking like a drift.
  if (diff.error) {
    console.error(`failed to execute git diff: ${diff.error.message}`);
  }
  // Print the actual diff AND git's own diagnostics so CI failures are
  // self-diagnosing (content drift vs ordering vs git errors such as
  // "dubious ownership" — any non-zero status lands here, not just 1).
  console.error(`git diff exit status: ${diff.status}`);
  if (diff.stdout) {
    console.error('--- git diff stdout (first 40 lines) ---');
    console.error(diff.stdout.split('\n').slice(0, 40).join('\n'));
  }
  if (diff.stderr) {
    console.error('--- git diff stderr ---');
    console.error(diff.stderr);
  }
  process.exit(1);
}

console.log('OK: apps/api/src/openapi.json is in sync with route definitions.');
