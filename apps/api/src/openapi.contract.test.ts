import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Contract ratchet: the generator emits stub responses (200: {description})
// for every route, so "in the spec" says nothing about the shape of an
// answer. These endpoints are consumed by the first screen a user sees or
// by the deploy tooling; each MUST carry a real JSON-schema for its 200
// response. Add new entries as schemas get written — never remove.
const specPath = join(dirname(fileURLToPath(import.meta.url)), 'openapi.json');
const spec = JSON.parse(readFileSync(specPath, 'utf-8'));

const CRITICAL_CONTRACTS: Array<{ path: string; method: string }> = [
  { path: '/api/auth/me', method: 'get' },
  { path: '/api/auth/mode', method: 'get' },
  { path: '/api/setup/status', method: 'get' },
  { path: '/api/monitoring/health', method: 'get' },
  { path: '/api/monitoring/summary', method: 'get' },
  { path: '/api/providers/{orgId}', method: 'get' },
];

// Minimal structural JSON-Schema sanity (no ajv dependency): types are
// known keywords, required names exist in properties, nested objects check
// one level deep. Catches hand-written typos, not full-schema invalidity.
function assertSchemaShape(node: unknown, where: string): void {
  if (node === null || typeof node !== 'object') {
    throw new Error(`${where}: schema is not an object`);
  }
  const s = node as Record<string, unknown>;
  const validTypes = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];
  if (s.type !== undefined && !validTypes.includes(s.type as string)) {
    throw new Error(`${where}: unknown type ${String(s.type)}`);
  }
  if (s.type === 'object') {
    const props = (s.properties ?? {}) as Record<string, unknown>;
    for (const req of (s.required ?? []) as string[]) {
      if (!(req in props)) throw new Error(`${where}: required '${req}' missing from properties`);
    }
    for (const [name, child] of Object.entries(props)) {
      if (child !== null && typeof child === 'object' && 'type' in (child as object)) {
        assertSchemaShape(child, `${where}.${name}`);
      }
    }
  }
  if (s.type === 'array' && s.items !== undefined) {
    assertSchemaShape(s.items, `${where}[]`);
  }
}

describe('OpenAPI contracts (critical endpoints)', () => {
  for (const { path, method } of CRITICAL_CONTRACTS) {
    it(`${method.toUpperCase()} ${path} documents its 200 response schema`, () => {
      const op = spec.paths?.[path]?.[method];
      expect(op, `operation missing from spec: ${method} ${path}`).toBeTruthy();
      const schema = op.responses?.['200']?.content?.['application/json']?.schema;
      expect(
        schema,
        `stub 200 response (no schema) for ${method} ${path} — write one`
      ).toBeTruthy();
      expect(() => assertSchemaShape(schema, `${method} ${path}`)).not.toThrow();
    });
  }
});
