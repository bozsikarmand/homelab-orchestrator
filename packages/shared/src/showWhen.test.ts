import { describe, it, expect } from 'vitest';
import { showWhenSatisfied, filterVisibleVariables } from './showWhen.js';

describe('showWhenSatisfied', () => {
  it('shows variables without a condition unconditionally', () => {
    expect(showWhenSatisfied({ name: 'x' }, {})).toBe(true);
    expect(showWhenSatisfied({ name: 'x' }, { other: 1 })).toBe(true);
  });

  it('matches string equality', () => {
    const v = { name: 'x', showWhen: { field: 'mode', value: 'advanced' } };
    expect(showWhenSatisfied(v, { mode: 'advanced' })).toBe(true);
    expect(showWhenSatisfied(v, { mode: 'simple' })).toBe(false);
  });

  it('normalizes booleans: config true vs expected "true"', () => {
    const v = { name: 'x', showWhen: { field: 'flag', value: 'true' } };
    expect(showWhenSatisfied(v, { flag: true })).toBe(true);
    expect(showWhenSatisfied(v, { flag: 'true' })).toBe(true);
    expect(showWhenSatisfied(v, { flag: false })).toBe(false);
  });

  it('normalizes booleans: expected true vs config "true"', () => {
    const v = { name: 'x', showWhen: { field: 'flag', value: true } };
    expect(showWhenSatisfied(v, { flag: 'true' })).toBe(true);
    expect(showWhenSatisfied(v, { flag: true })).toBe(true);
    expect(showWhenSatisfied(v, { flag: 'false' })).toBe(false);
  });

  it('matches numbers', () => {
    const v = { name: 'x', showWhen: { field: 'level', value: 2 } };
    expect(showWhenSatisfied(v, { level: 2 })).toBe(true);
    expect(showWhenSatisfied(v, { level: 3 })).toBe(false);
  });

  it('matches any value in an array condition', () => {
    const v = { name: 'x', showWhen: { field: 'tier', value: ['pro', 'enterprise'] } };
    expect(showWhenSatisfied(v, { tier: 'pro' })).toBe(true);
    expect(showWhenSatisfied(v, { tier: 'enterprise' })).toBe(true);
    expect(showWhenSatisfied(v, { tier: 'free' })).toBe(false);
  });

  it('normalizes booleans inside array conditions', () => {
    const v = { name: 'x', showWhen: { field: 'flag', value: [true, 'yes'] } };
    expect(showWhenSatisfied(v, { flag: 'true' })).toBe(true);
    expect(showWhenSatisfied(v, { flag: true })).toBe(true);
    expect(showWhenSatisfied(v, { flag: 'no' })).toBe(false);
  });

  it('hides the variable when the field is missing', () => {
    const v = { name: 'x', showWhen: { field: 'mode', value: 'advanced' } };
    expect(showWhenSatisfied(v, {})).toBe(false);
  });

  it('falls back to defaults when the config has no value', () => {
    const v = { name: 'x', showWhen: { field: 'mode', value: 'advanced' } };
    expect(showWhenSatisfied(v, {}, { mode: 'advanced' })).toBe(true);
    expect(showWhenSatisfied(v, { mode: 'simple' }, { mode: 'advanced' })).toBe(false);
  });
});

describe('filterVisibleVariables', () => {
  const variables = [
    { name: 'always' },
    { name: 'advancedOnly', showWhen: { field: 'mode', value: 'advanced' } },
    { name: 'proOnly', showWhen: { field: 'tier', value: ['pro', 'enterprise'] } },
  ];

  it('keeps only variables whose conditions are satisfied', () => {
    const result = filterVisibleVariables(variables, { mode: 'advanced', tier: 'free' });
    expect(result.map((v) => v.name)).toEqual(['always', 'advancedOnly']);
  });

  it('returns everything when all conditions match', () => {
    const result = filterVisibleVariables(variables, { mode: 'advanced', tier: 'pro' });
    expect(result).toHaveLength(3);
  });

  it('returns only unconditional variables when nothing matches', () => {
    const result = filterVisibleVariables(variables, {});
    expect(result.map((v) => v.name)).toEqual(['always']);
  });
});
