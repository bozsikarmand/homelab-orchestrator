#!/usr/bin/env node
/* global console, process */
/* eslint-disable no-console */
/**
 * Detect circular dependencies with madge and fail on unexpected ones.
 *
 * Ratchet rule (same philosophy as the coverage thresholds): the allowlist
 * below contains KNOWN cycles that are intentionally broken at runtime with
 * dynamic `await import()` edges (see the comments at those import sites).
 * Never add new entries — refactor to break the cycle instead. Removing an
 * entry (after breaking the cycle for real) is always welcome.
 *
 * The generated Prisma client (`generated/prisma`) is excluded: it is
 * machine-generated code with intentional internal cross-references.
 *
 * Run from repo root:
 *   node scripts/check-circular.mjs
 */

import madge from 'madge';

const TARGETS = [
  { entry: 'apps/api/src/index.ts', tsConfig: 'apps/api/tsconfig.json' },
  { entry: 'apps/web/src/main.tsx', tsConfig: 'apps/web/tsconfig.json' },
  { entry: 'packages/shared/src/index.ts', tsConfig: 'packages/shared/tsconfig.json' },
  { entry: 'packages/cli/src/index.ts', tsConfig: 'packages/cli/tsconfig.json' },
];

// Known lazy cycles, as sorted JSON arrays of the modules involved
// (paths relative to the target's src dir, extension included).
const KNOWN_CYCLES = [
  // config.ts lazily awaits openbao-factory.ts at call time.
  JSON.stringify(['services/config.ts', 'services/openbao-factory.ts']),
  // alert-notifier.ts lazily imports ../index.ts for the WebSocket server
  // ("Dynamic import to avoid circular dependency with index.ts").
  JSON.stringify([
    'index.ts',
    'jobs/handlers/backup-cleanup.ts',
    'jobs/processor.ts',
    'services/alert-notifier.ts',
    'services/monitor.ts',
  ]),
];

function srcDirOf(entry) {
  return entry.slice(0, entry.lastIndexOf('/src/') + 4);
}

let failed = false;

for (const target of TARGETS) {
  const result = await madge(target.entry, {
    tsConfig: target.tsConfig,
    fileExtensions: ['ts', 'tsx'],
    excludeRegExp: [/generated\/prisma/],
  });
  const srcDir = srcDirOf(target.entry);
  const cycles = result
    .circular()
    .map((cycle) => cycle.map((modulePath) => modulePath.replace(srcDir, '')));

  const unexpected = cycles.filter(
    (cycle) => !KNOWN_CYCLES.includes(JSON.stringify([...cycle].sort()))
  );

  if (unexpected.length === 0) {
    console.log(`✓ ${target.entry}: no unexpected circular dependencies`);
  } else {
    failed = true;
    console.error(`✗ ${target.entry}: ${unexpected.length} unexpected circular dependency(ies):`);
    for (const cycle of unexpected) {
      console.error(`  ${cycle.join(' > ')}`);
    }
  }
}

if (failed) {
  console.error(
    '\nNew cycles must be broken (e.g. via dynamic import or module extraction), not allowlisted.'
  );
  process.exit(1);
}
