import { describe, it, expect } from 'vitest';
import { inferGateway, getServicePort, getVmPrefixes } from './utils.js';
import type { ServiceDefinition } from '../catalog.js';

/** Helper to build a minimal ServiceDefinition with given variables. */
function makeDef(variables: Array<{ name: string }>): ServiceDefinition {
  return {
    slug: 'test',
    name: 'test',
    displayName: 'Test',
    description: '',
    version: '1.0',
    icon: '',
    category: 'test',
    resources: {
      minCores: 1,
      minMemoryMB: 512,
      minDiskGB: 10,
      recommendedCores: 2,
      recommendedMemoryMB: 1024,
      recommendedDiskGB: 20,
    },
    dependencies: [],
    dependents: [],
    ports: [],
    variables: variables.map((v) => ({ ...v, type: 'string' as const, label: v.name })),
    terraform: { module: 'test', variableMapping: {}, outputs: [] },
  };
}

describe('inferGateway', () => {
  it('infers gateway from IP with CIDR', () => {
    expect(inferGateway('192.168.100.50/24')).toBe('192.168.100.1');
  });

  it('infers gateway from bare IP', () => {
    expect(inferGateway('10.0.1.25')).toBe('10.0.1.1');
  });

  it('returns empty string for invalid input', () => {
    expect(inferGateway('invalid')).toBe('');
  });
});

describe('getServicePort', () => {
  it('returns 8200 for openbao', () => {
    expect(getServicePort('openbao')).toBe(8200);
  });

  it('returns 8080 for keycloak', () => {
    expect(getServicePort('keycloak')).toBe(8080);
  });

  it('returns 80 for unknown services', () => {
    expect(getServicePort('unknown')).toBe(80);
  });
});

describe('getVmPrefixes', () => {
  it('returns empty array when no ip_address variables', () => {
    const def = makeDef([{ name: 'admin_password' }, { name: 'db_name' }]);
    expect(getVmPrefixes(def)).toEqual([]);
  });

  it('returns prefixes for multi-VM services', () => {
    const def = makeDef([
      { name: 'db_ip_address' },
      { name: 'web_ip_address' },
      { name: 'admin_password' },
    ]);
    expect(getVmPrefixes(def)).toEqual(['db', 'web']);
  });

  it('returns empty array when deployment_mode is single', () => {
    const def = makeDef([{ name: 'db_ip_address' }, { name: 'web_ip_address' }]);
    expect(getVmPrefixes(def, { deployment_mode: 'single' })).toEqual([]);
  });
});
