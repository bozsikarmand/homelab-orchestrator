import { describe, it, expect } from 'vitest';
import { applyDeploymentStrategy } from './deploy-engine.js';

describe('applyDeploymentStrategy (F-P6-005)', () => {
  it('injects blue-green variables', () => {
    const tfvars: Record<string, unknown> = {};
    applyDeploymentStrategy(tfvars, {
      deploymentMode: 'blue-green',
      activeColor: 'blue',
      canaryWeight: null,
    });
    expect(tfvars).toEqual({
      deployment_mode: 'blue-green',
      active_color: 'blue',
    });
  });

  it('injects canary weight', () => {
    const tfvars: Record<string, unknown> = {};
    applyDeploymentStrategy(tfvars, {
      deploymentMode: 'canary',
      activeColor: null,
      canaryWeight: 25,
    });
    expect(tfvars).toEqual({
      deployment_mode: 'canary',
      canary_weight: 25,
    });
  });

  it('leaves standard deployments untouched', () => {
    const tfvars: Record<string, unknown> = { foo: 'bar' };
    applyDeploymentStrategy(tfvars, {
      deploymentMode: 'standard',
      activeColor: null,
      canaryWeight: null,
    });
    expect(tfvars).toEqual({ foo: 'bar' });
  });
});
