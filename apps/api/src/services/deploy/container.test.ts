import { describe, it, expect } from 'vitest';
import { prepareEffectiveConfig } from './container.js';
import type { ServiceDefinition } from '../catalog.js';

function makeDefinition(variables: ServiceDefinition['variables'] = []): ServiceDefinition {
  return {
    slug: 'test',
    name: 'Test',
    displayName: 'Test',
    description: '',
    version: '1.0',
    icon: 'box',
    category: 'other',
    tags: [],
    dependencies: [],
    variables,
  } as ServiceDefinition;
}

describe('prepareEffectiveConfig', () => {
  it('returns config unchanged when no generated variables', () => {
    const definition = makeDefinition([{ name: 'foo', label: 'Foo', type: 'string' }]);
    const config = { foo: 'bar' };
    const result = prepareEffectiveConfig(definition, config);
    expect(result.foo).toBe('bar');
  });

  it('generates password for variable with generate: true', () => {
    const definition = makeDefinition([
      { name: 'password', label: 'Password', type: 'password', generate: true, generateLength: 16 },
    ]);
    const result = prepareEffectiveConfig(definition, {});
    expect(typeof result.password).toBe('string');
    expect((result.password as string).length).toBe(16);
  });

  it('does not override user-provided value', () => {
    const definition = makeDefinition([
      { name: 'password', label: 'Password', type: 'password', generate: true },
    ]);
    const result = prepareEffectiveConfig(definition, { password: 'user-secret' });
    expect(result.password).toBe('user-secret');
  });

  it('respects showWhen condition for generated variables', () => {
    const definition = makeDefinition([
      { name: 'mode', label: 'Mode', type: 'string' },
      {
        name: 'db_password',
        label: 'DB Password',
        type: 'password',
        generate: true,
        showWhen: { field: 'mode', value: 'advanced' },
      },
    ]);

    const basic = prepareEffectiveConfig(definition, { mode: 'basic' });
    expect(basic.db_password).toBeUndefined();

    const advanced = prepareEffectiveConfig(definition, { mode: 'advanced' });
    expect(typeof advanced.db_password).toBe('string');
    expect((advanced.db_password as string).length).toBeGreaterThan(0);
  });
});
