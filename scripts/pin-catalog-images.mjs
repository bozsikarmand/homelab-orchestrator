#!/usr/bin/env node
/* global console, process */
/* eslint-disable no-console */
/**
 * Bulk-pin service-catalogue container images for F-P4-001.
 *
 * For every compose.yaml under packages/services:
 *   - `image: foo:latest`       -> `image: foo@sha256:<digest>`
 *   - `image: foo:${VAR:-release}` -> `image: foo:${VAR:-release@sha256:<digest>}`
 *
 * Images that cannot be resolved (network, auth, missing tag) are reported and left untouched.
 *
 * Run from repo root:
 *   node scripts/pin-catalog-images.mjs
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const FLOATING_TAG_RE = /^(.*?):((?:latest|edge|nightly|main|master)(?:[-_.].*)?)$/;
const FLOATING_VAR_RE = /^(.*?):(\$\{([A-Za-z0-9_]+):-(release|main|master|nightly|edge)\})$/;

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

function execSkopeo(imageRef) {
  return new Promise((resolve, reject) => {
    execFile(
      'skopeo',
      ['inspect', `docker://${imageRef}`, '--format', '{{.Digest}}'],
      { timeout: 60000 },
      (err, stdout) => {
        if (err) return reject(err);
        resolve(stdout.trim());
      }
    );
  });
}

async function withConcurrency(items, limit, fn) {
  const results = [];
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx]);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function main() {
  const servicesDir = path.join(root, 'packages', 'services');
  const files = (await findFiles(servicesDir, '.yaml')).filter(
    (f) => f.endsWith('compose.yaml') || f.endsWith('compose.yml')
  );

  // Collect every floating image reference across all compose files.
  const targets = [];
  for (const file of files) {
    const content = await fs.readFile(file, 'utf-8');
    const lines = content.split('\n');
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const match = line.match(/^([ \t]*image:\s*)(.+?)(\s*)$/);
      if (!match) continue;
      const [, prefix, imageExpr, suffix] = match;
      const bare = imageExpr.replace(/^["']|["']$/g, '');

      const tagMatch = bare.match(FLOATING_TAG_RE);
      if (tagMatch) {
        targets.push({
          file,
          line: idx,
          fullLine: line,
          prefix,
          suffix,
          imageExpr,
          bare,
          type: 'tag',
          base: tagMatch[1],
          tag: tagMatch[2],
          resolvable: `${tagMatch[1]}:${tagMatch[2]}`,
        });
        continue;
      }

      const varMatch = bare.match(FLOATING_VAR_RE);
      if (varMatch) {
        targets.push({
          file,
          line: idx,
          fullLine: line,
          prefix,
          suffix,
          imageExpr,
          bare,
          type: 'var',
          base: varMatch[1],
          varExpr: varMatch[2],
          varName: varMatch[3],
          defaultTag: varMatch[4],
          resolvable: `${varMatch[1]}:${varMatch[4]}`,
        });
      }
    }
  }

  console.log(
    `Found ${targets.length} floating image reference(s) in ${files.length} compose file(s).`
  );

  // Resolve digests with limited concurrency.
  const resolutions = await withConcurrency(targets, 5, async (t) => {
    try {
      const digest = await execSkopeo(t.resolvable);
      return { ok: true, digest };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  // Group edits by file.
  const editsByFile = new Map();
  const failures = [];
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    const res = resolutions[i];
    if (!res.ok) {
      failures.push(`${path.relative(root, t.file)}:${t.line + 1}  ${t.bare}  (${res.error})`);
      continue;
    }

    const digest = res.digest;
    const rel = path.relative(root, t.file);
    let newExpr;
    if (t.type === 'tag') {
      newExpr = `${t.base}@${digest}`;
    } else {
      // Pin the default value inside the variable expression.
      const pinnedDefault = `${t.defaultTag}@${digest}`;
      newExpr = t.bare.replace(t.varExpr, `\${${t.varName}:-${pinnedDefault}}`);
    }

    // Quote the value only if the original was quoted or if it now contains
    // a colon-space sequence that would break YAML plain scalars.
    const wasQuoted = /^["']/.test(t.imageExpr);
    const needsQuote = !wasQuoted && /:\s/.test(newExpr);
    const rendered = `${t.prefix}${needsQuote ? '"' : ''}${newExpr}${needsQuote ? '"' : ''}${t.suffix}`;

    if (!editsByFile.has(t.file)) editsByFile.set(t.file, []);
    editsByFile
      .get(t.file)
      .push({ line: t.line, old: t.fullLine, new: rendered, rel, bare: t.bare, newExpr });
    console.log(`  ${rel}:${t.line + 1}  ${t.bare}  ->  ${newExpr}`);
  }

  // Apply edits.
  for (const [file, edits] of editsByFile) {
    const content = await fs.readFile(file, 'utf-8');
    const lines = content.split('\n');
    for (const edit of edits) {
      lines[edit.line] = edit.new;
    }
    await fs.writeFile(file, lines.join('\n'), 'utf-8');
  }

  console.log(
    `\nPinned ${targets.length - failures.length} of ${targets.length} image reference(s).`
  );
  if (failures.length > 0) {
    console.log(`\nSkipped ${failures.length} unresolved image(s):`);
    for (const f of failures) console.log(`  - ${f}`);
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
