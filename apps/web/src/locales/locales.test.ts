import { describe, it, expect } from 'vitest';
import en from '../locales/en.json';
import huFormal from '../locales/hu-formal.json';
import huInformal from '../locales/hu-informal.json';

// The component tests mock t() and return the key, so a missing or malformed
// locale entry never fails them — it fails USERS (raw keys on screen). These
// structural checks catch the classes the mocks cannot (e.g. 2026-09-27:
// nav.section was overwritten to a plain string instead of the nested
// object, rendering raw NAV.SECTION.* keys in the sidebar).
type LeafMap = Map<string, 'string' | 'number' | 'boolean'>;

function leaves(node: unknown, prefix = '', out: LeafMap = new Map()): LeafMap {
  if (node !== null && typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (v !== null && typeof v === 'object') leaves(v, p, out);
      else out.set(p, typeof v as 'string' | 'number' | 'boolean');
    }
  }
  return out;
}

describe('locale files', () => {
  const locales = { en, 'hu-formal': huFormal, 'hu-informal': huInformal } as const;

  it('hu locales cover every en key with the same leaf type', () => {
    const enLeaves = leaves(en);
    expect(enLeaves.size).toBeGreaterThan(1000);
    for (const name of ['hu-formal', 'hu-informal'] as const) {
      const p = leaves(locales[name]);
      for (const [key, type] of enLeaves) {
        expect(p.has(key), `${name} missing key: ${key}`).toBe(true);
        expect(p.get(key), `${name} type mismatch at ${key} (en leaf is ${type})`).toBe(type);
      }
    }
  });

  it('has no empty translations', () => {
    for (const [name, data] of Object.entries(locales)) {
      for (const [key] of leaves(data)) {
        const value = key
          .split('.')
          .reduce<unknown>(
            (acc, part) =>
              acc !== null && typeof acc === 'object'
                ? (acc as Record<string, unknown>)[part]
                : undefined,
            data
          );
        expect(String(value).trim(), `${name} empty value at ${key}`).not.toBe('');
      }
    }
  });
});
