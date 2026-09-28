#!/usr/bin/env node
/* global console, process */
/* eslint-disable no-console */
// yara:allow pipe_to_shell — this file DETECTS the pattern; the strings below
// are the detection regexes, not live installs.
/**
 * Verify that the service catalogue and core provisioning scripts do not use
 * floating container image tags or unpinned remote installers.
 *
 * This is an enforcement helper for F-P4-001 and F-P4-002. It exits with code 1
 * when any of the following are found:
 *   - compose.yaml image references using :latest or variable defaults like
 *     ${FOO:-release}, ${FOO:-main}, ${FOO:-master}, ${FOO:-nightly}, ${FOO:-edge}
 *   - shell scripts in homelab-core containing curl ... | bash patterns or
 *     downloads from github.com/.../latest/download without checksum verification
 *
 * Run from repo root:
 *   node scripts/verify-pinning.js
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const FLOATING_TAG_RE = /:(latest|edge|nightly|main|master)\b/g;
const FLOATING_VAR_RE = /:\$\{[A-Za-z0-9_]+:-(release|main|master|nightly|edge)\}/g;
const CURL_PIPE_RE = /curl\s+[^|\n]*\|\s*(bash|sh|sudo\s+sh|sudo\s+bash)/i;
const LATEST_DOWNLOAD_RE = /github\.com\/[^/]+\/[^/]+\/releases\/latest\/download\//i;
const SHA_VERIFY_RE = /(sha256sum|shasum|sha512sum|"sha256":|sha256=)/i;

async function findFiles(dir, pattern) {
  const results = [];
  async function walk(current) {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.endsWith(pattern)) {
        results.push(full);
      }
    }
  }
  await walk(dir);
  return results;
}

async function loadAllowlist() {
  try {
    const raw = await fs.readFile(path.join(root, '.pinning-allowlist.json'), 'utf-8');
    return new Set(JSON.parse(raw).map((entry) => entry.image));
  } catch {
    return new Set();
  }
}

async function main() {
  const issues = [];
  const allowed = await loadAllowlist();

  // ---------------------------------------------------------------------------
  // F-P4-001 — service catalogue image pinning
  // ---------------------------------------------------------------------------
  const servicesDir = path.join(root, 'packages', 'services');
  const composeFiles = await findFiles(servicesDir, '.yaml');
  for (const file of composeFiles) {
    if (!file.endsWith('compose.yaml') && !file.endsWith('compose.yml')) continue;
    const content = await fs.readFile(file, 'utf-8');
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.includes('image:')) continue;
      if (FLOATING_TAG_RE.test(line) || FLOATING_VAR_RE.test(line)) {
        const imageExpr = line.match(/image:\s*["']?(.+?)["']?(?:\s|$)/)?.[1];
        if (imageExpr && allowed.has(imageExpr)) continue;
        issues.push(`${path.relative(root, file)}:${i + 1}  ${line.trim()}`);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // F-P4-002 — homelab-core installer pinning
  // ---------------------------------------------------------------------------
  const coreDir = path.join(root, '..', 'homelab-core');
  try {
    await fs.access(coreDir);
    const shellFiles = (await findFiles(coreDir, '.sh')).concat(await findFiles(coreDir, '.bash'));
    for (const file of shellFiles) {
      const content = await fs.readFile(file, 'utf-8');
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (CURL_PIPE_RE.test(line) || LATEST_DOWNLOAD_RE.test(line)) {
          // Allow if the same script also contains a checksum verification line
          if (!SHA_VERIFY_RE.test(content)) {
            issues.push(`${path.relative(root, file)}:${i + 1}  ${line.trim()}`);
          }
        }
      }
    }
  } catch {
    // homelab-core may not be checked out next to the orchestrator in CI
  }

  if (issues.length === 0) {
    console.log('OK: no floating image tags or unpinned remote installers found.');
    process.exit(0);
  }

  console.error('Supply-chain pinning issues found (F-P4-001 / F-P4-002):');
  for (const issue of issues) {
    console.error(`  - ${issue}`);
  }
  console.error(`\nTotal: ${issues.length}`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
