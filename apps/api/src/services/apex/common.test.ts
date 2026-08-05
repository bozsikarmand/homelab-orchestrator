import { describe, it, expect } from 'vitest';
import { unwrapOutput } from './common.js';

describe('unwrapOutput', () => {
  it('returns null for null and undefined', () => {
    expect(unwrapOutput(null)).toBeNull();
    expect(unwrapOutput(undefined)).toBeNull();
  });

  it('unwraps terraform {value, type} output objects', () => {
    expect(unwrapOutput({ value: '10.0.0.5', type: 'string' })).toBe('10.0.0.5');
    expect(unwrapOutput({ value: 8080, type: 'number' })).toBe(8080);
  });

  it('passes plain values through unchanged', () => {
    expect(unwrapOutput('10.0.0.5')).toBe('10.0.0.5');
    expect(unwrapOutput(1521)).toBe(1521);
    expect(unwrapOutput(false)).toBe(false);
  });

  it('passes objects without a value key through unchanged', () => {
    const raw = { ip: '10.0.0.5' };
    expect(unwrapOutput(raw)).toBe(raw);
  });
});
