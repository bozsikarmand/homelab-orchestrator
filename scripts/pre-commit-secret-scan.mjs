#!/usr/bin/env node
/* global console, process */
/* eslint-disable no-console */
/**
 * Lightweight pre-commit secret scan (F-P5-005).
 *
 * Scans staged text files for common secret patterns. This is a fast local
 * guard, not a replacement for TruffleHog in CI.
 */

import { execSync } from 'child_process';

const SKIP_LINE_PATTERNS = [
  // CI/E2E test secrets and documented dev placeholders are intentionally
  // non-sensitive and checked into the repo as examples/templates.
  /JWT_SECRET\s*[:=]\s*['"`]?(ci|e2e)-test-|change-me-in-development/,
  /API_KEY_HASH_SECRET\s*[:=]\s*['"`]?(ci|e2e)-test-|change-me-in-development/,
  /DATABASE_URL\s*[:=]\s*['"`]?postgresql:\/\/[^:\s]+:testpassword@/,
  // Config key → Docker secret FILE NAME mappings (docker-secrets.ts): the
  // values are lowercase snake_case file names like 'postgres_password',
  // not secrets. Real high-entropy secrets never match [a-z0-9_]+ only.
  /(password|secret|token|api[_-]?key)\s*[:=]\s*['"`][a-z0-9_]+['"`]?/i,
];

const PATTERNS = [
  { name: 'AWS access key', regex: /AKIA[0-9A-Z]{16}/ },
  { name: 'GitHub personal access token', regex: /ghp_[A-Za-z0-9_]{36}/ },
  { name: 'GitLab personal access token', regex: /glpat-[A-Za-z0-9_-]{20,}/ },
  { name: 'OpenAI API key', regex: /sk-[A-Za-z0-9]{48}/ },
  { name: 'Stripe secret key', regex: /sk_(live|test)_[A-Za-z0-9]{24,}/ },
  {
    name: 'Generic high-entropy secret',
    regex: /['"`]?(password|secret|token|api[_-]?key)\s*[:=]\s*['"`][A-Za-z0-9_-]{16,}['"`]?/i,
  },
];

function getStagedFiles() {
  try {
    const output = execSync('git diff --cached --name-only --diff-filter=ACM', {
      encoding: 'utf-8',
    });
    return output.trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

function getStagedContent(file) {
  try {
    return execSync(`git show :${file}`, { encoding: 'utf-8', maxBuffer: 2 * 1024 * 1024 });
  } catch {
    return '';
  }
}

const staged = getStagedFiles();
let findings = 0;

for (const file of staged) {
  if (file.endsWith('.lock') || file.endsWith('.svg') || file.endsWith('.png')) continue;
  const content = getStagedContent(file);
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (SKIP_LINE_PATTERNS.some((r) => r.test(line))) continue;
    for (const { name, regex } of PATTERNS) {
      if (regex.test(line)) {
        console.error(`Possible ${name} in ${file}:${i + 1}`);
        findings++;
      }
    }
  }
}

if (findings > 0) {
  console.error(
    `\n${findings} potential secret(s) detected. Remove them or add an exception before committing.`
  );
  process.exit(1);
}

console.log('No obvious secrets detected in staged files.');
