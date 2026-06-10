import { describe, it, expect } from 'vitest';
import { showWhenSatisfied, filterVisibleVariables } from '@homelab/shared';

describe('showWhenSatisfied', () => {
  it('returns true when no showWhen condition is set', () => {
    const result = showWhenSatisfied({ name: 'x' }, { someField: 'value' });
    expect(result).toBe(true);
  });

  it('matches exact string values', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'mode', value: 'advanced' } },
      { mode: 'advanced' }
    );
    expect(result).toBe(true);
  });

  it('returns false when string values do not match', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'mode', value: 'advanced' } },
      { mode: 'simple' }
    );
    expect(result).toBe(false);
  });

  it('normalizes true boolean to string "true" for comparison', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'enabled', value: true } },
      { enabled: 'true' }
    );
    expect(result).toBe(true);
  });

  it('normalizes false boolean to string "false" for comparison', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'enabled', value: false } },
      { enabled: 'false' }
    );
    expect(result).toBe(true);
  });

  it('handles actual boolean values in config', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'enabled', value: true } },
      { enabled: true }
    );
    expect(result).toBe(true);
  });

  it('returns false when boolean normalization fails', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'enabled', value: true } },
      { enabled: 'false' }
    );
    expect(result).toBe(false);
  });

  it('matches numeric values', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'count', value: 3 } },
      { count: 3 }
    );
    expect(result).toBe(true);
  });

  it('returns false when numeric values differ', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'count', value: 3 } },
      { count: 5 }
    );
    expect(result).toBe(false);
  });

  it('matches array values (includes)', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'region', value: ['eu', 'us'] } },
      { region: 'us' }
    );
    expect(result).toBe(true);
  });

  it('returns false when value not in array', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'region', value: ['eu', 'us'] } },
      { region: 'asia' }
    );
    expect(result).toBe(false);
  });

  it('handles array with boolean normalization', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'enabled', value: [true, false] } },
      { enabled: 'true' }
    );
    expect(result).toBe(true);
  });

  it('falls back to default values when config field is missing', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'mode', value: 'advanced' } },
      {},
      { mode: 'advanced' }
    );
    expect(result).toBe(true);
  });

  it('prefers config value over default', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'mode', value: 'advanced' } },
      { mode: 'simple' },
      { mode: 'advanced' }
    );
    expect(result).toBe(false);
  });

  it('handles undefined/null config values', () => {
    const result = showWhenSatisfied(
      { name: 'x', showWhen: { field: 'mode', value: 'advanced' } },
      { mode: undefined }
    );
    expect(result).toBe(false);
  });
});

describe('filterVisibleVariables', () => {
  it('filters variables based on showWhen conditions', () => {
    const variables = [
      { name: 'always_visible' },
      { name: 'conditional', showWhen: { field: 'mode', value: 'advanced' } },
      { name: 'another_conditional', showWhen: { field: 'mode', value: 'simple' } },
    ];

    const result = filterVisibleVariables(variables, { mode: 'advanced' });
    expect(result).toHaveLength(2);
    expect(result.map((v) => v.name)).toEqual(['always_visible', 'conditional']);
  });

  it('returns all variables when config matches all conditions', () => {
    const variables = [
      { name: 'a', showWhen: { field: 'x', value: true } },
      { name: 'b', showWhen: { field: 'y', value: false } },
    ];

    const result = filterVisibleVariables(variables, { x: 'true', y: 'false' });
    expect(result).toHaveLength(2);
  });

  it('returns empty array when no conditions match', () => {
    const variables = [
      { name: 'a', showWhen: { field: 'x', value: 'foo' } },
      { name: 'b', showWhen: { field: 'x', value: 'bar' } },
    ];

    const result = filterVisibleVariables(variables, { x: 'baz' });
    expect(result).toHaveLength(0);
  });
});
