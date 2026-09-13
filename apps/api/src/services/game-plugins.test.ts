import { describe, it, expect } from 'vitest';
import { parsePluginChecksums } from './game-plugins.js';

describe('parsePluginChecksums (F-P2-010)', () => {
  it('parses a comma-separated id=sha256 map', () => {
    const input =
      'bluemap=aabbccdd00112233aabbccdd00112233aabbccdd00112233aabbccdd00112233, essentialsx=0011223300112233001122330011223300112233001122330011223300112233';
    const map = parsePluginChecksums(input);
    expect(map.size).toBe(2);
    expect(map.get('bluemap')).toBe(
      'aabbccdd00112233aabbccdd00112233aabbccdd00112233aabbccdd00112233'
    );
    expect(map.get('essentialsx')).toBe(
      '0011223300112233001122330011223300112233001122330011223300112233'
    );
  });

  it('returns an empty map for missing/empty input', () => {
    expect(parsePluginChecksums(undefined).size).toBe(0);
    expect(parsePluginChecksums('').size).toBe(0);
  });

  it('skips malformed entries', () => {
    const map = parsePluginChecksums(
      'bluemap=bad, noequals, valid=0011223300112233001122330011223300112233001122330011223300112233'
    );
    expect(map.size).toBe(1);
    expect(map.has('bluemap')).toBe(false);
    expect(map.has('valid')).toBe(true);
  });
});
