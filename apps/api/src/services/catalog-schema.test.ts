import { describe, it, expect } from 'vitest';
import {
  validateServiceDefinition,
  validateServiceDefinitionSafe,
  validateCatalog,
  validateCatalogSafe,
} from './catalog-schema.js';

/** Minimal valid service definition for testing. */
function minimalService(overrides: Record<string, unknown> = {}) {
  return {
    slug: 'test-service',
    name: 'Test Service',
    displayName: 'Test Service',
    description: 'A test service',
    version: '1.0.0',
    icon: 'test-icon',
    category: 'test',
    resources: {
      minCores: 1,
      minMemoryMB: 512,
      minDiskGB: 10,
    },
    terraform: {
      module: 'test/module',
    },
    ...overrides,
  };
}

describe('validateServiceDefinition', () => {
  it('accepts a minimal valid service definition', () => {
    const result = validateServiceDefinition(minimalService());
    expect(result.slug).toBe('test-service');
    expect(result.name).toBe('Test Service');
  });

  it('accepts a full service definition with all optional fields', () => {
    const def = minimalService({
      providers: ['PROXMOX', 'HETZNER'],
      tier: 'PRO',
      docs: { url: 'https://example.com', setup: 'Run the setup script' },
      resources: {
        minCores: 2,
        minMemoryMB: 1024,
        minDiskGB: 20,
        recommendedCores: 4,
        recommendedMemoryMB: 2048,
        recommendedDiskGB: 40,
      },
      dependencies: ['apex'],
      dependents: ['app1'],
      ports: [{ port: 8080, protocol: 'tcp', description: 'HTTP' }],
      skipCloudflareDns: true,
      variables: [
        {
          name: 'admin_password',
          type: 'password',
          label: 'Admin Password',
          generate: true,
          generateLength: 32,
        },
        {
          name: 'db_name',
          type: 'string',
          label: 'Database Name',
          default: 'mydb',
          required: true,
        },
        {
          name: 'enable_ssl',
          type: 'boolean',
          label: 'Enable SSL',
          default: true,
        },
        {
          name: 'region',
          type: 'select',
          label: 'Region',
          options: [
            { value: 'eu', label: 'Europe' },
            { value: 'us', label: 'Americas' },
          ],
        },
        {
          name: 'plugins',
          type: 'searchable-multiselect',
          label: 'Plugins',
          source: 'spiget',
        },
        {
          name: 'advanced_config',
          type: 'textarea',
          label: 'Advanced Config',
          showWhen: { field: 'enable_ssl', value: true },
        },
      ],
      postDeploy: [
        { type: 'ssh', command: 'cat /tmp/hello', saveAs: 'hello' },
        { type: 'wait', seconds: 5, description: 'Wait for service' },
        { type: 'http', method: 'GET', url: 'http://localhost:8080/health', expectStatus: 200 },
      ],
      healthCheck: {
        type: 'http',
        path: '/health',
        port: 8080,
        interval: 30,
        timeout: 5,
      },
    });

    const result = validateServiceDefinition(def);
    expect(result.variables).toHaveLength(6);
    expect(result.dependencies).toEqual(['apex']);
    expect(result.postDeploy).toHaveLength(3);
  });

  it('accepts skipTraefikRouter and preserves it', () => {
    const result = validateServiceDefinition(
      minimalService({ skipCloudflareDns: true, skipTraefikRouter: true })
    );
    expect(result.skipTraefikRouter).toBe(true);
    expect(result.skipCloudflareDns).toBe(true);
  });

  describe('slug validation', () => {
    it('rejects uppercase letters', () => {
      expect(() => validateServiceDefinition(minimalService({ slug: 'Test-Service' }))).toThrow();
    });

    it('rejects spaces', () => {
      expect(() => validateServiceDefinition(minimalService({ slug: 'test service' }))).toThrow();
    });

    it('rejects special characters', () => {
      expect(() => validateServiceDefinition(minimalService({ slug: 'test_service' }))).toThrow();
    });

    it('accepts hyphens and numbers', () => {
      const result = validateServiceDefinition(minimalService({ slug: 'test-123-service' }));
      expect(result.slug).toBe('test-123-service');
    });

    it('rejects empty slug', () => {
      expect(() => validateServiceDefinition(minimalService({ slug: '' }))).toThrow();
    });
  });

  describe('required fields', () => {
    it('rejects missing name', () => {
      const def = minimalService();
      delete (def as any).name;
      expect(() => validateServiceDefinition(def)).toThrow();
    });

    it('rejects missing resources', () => {
      const def = minimalService();
      delete (def as any).resources;
      expect(() => validateServiceDefinition(def)).toThrow();
    });

    it('accepts missing terraform (optional for non-terraform services)', () => {
      const def = minimalService();
      delete (def as any).terraform;
      const result = validateServiceDefinition(def);
      expect(result.slug).toBe('test-service');
    });

    it('rejects terraform with an empty module', () => {
      expect(() =>
        validateServiceDefinition(minimalService({ terraform: { module: '' } }))
      ).toThrow();
    });
  });

  describe('variable validation', () => {
    it('rejects variable with invalid type', () => {
      expect(() =>
        validateServiceDefinition(
          minimalService({
            variables: [{ name: 'x', type: 'invalid', label: 'X' }],
          })
        )
      ).toThrow();
    });

    it('rejects variable without label', () => {
      expect(() =>
        validateServiceDefinition(
          minimalService({
            variables: [{ name: 'x', type: 'string' }],
          })
        )
      ).toThrow();
    });

    it('accepts valid showWhen with boolean value', () => {
      const result = validateServiceDefinition(
        minimalService({
          variables: [
            {
              name: 'x',
              type: 'string',
              label: 'X',
              showWhen: { field: 'y', value: true },
            },
          ],
        })
      );
      expect(result.variables![0].showWhen).toEqual({ field: 'y', value: true });
    });

    it('accepts valid showWhen with array value', () => {
      const result = validateServiceDefinition(
        minimalService({
          variables: [
            {
              name: 'x',
              type: 'string',
              label: 'X',
              showWhen: { field: 'y', value: ['a', 'b'] },
            },
          ],
        })
      );
      expect(result.variables![0].showWhen?.value).toEqual(['a', 'b']);
    });

    it('rejects generateLength out of range', () => {
      expect(() =>
        validateServiceDefinition(
          minimalService({
            variables: [
              {
                name: 'x',
                type: 'password',
                label: 'X',
                generate: true,
                generateLength: 200,
              },
            ],
          })
        )
      ).toThrow();
    });
  });

  describe('port validation', () => {
    it('rejects port number out of range', () => {
      expect(() =>
        validateServiceDefinition(
          minimalService({
            ports: [{ port: 70000, protocol: 'tcp', description: 'Bad port' }],
          })
        )
      ).toThrow();
    });

    it('rejects invalid protocol', () => {
      expect(() =>
        validateServiceDefinition(
          minimalService({
            ports: [{ port: 80, protocol: 'icmp', description: 'Bad protocol' }],
          })
        )
      ).toThrow();
    });
  });

  describe('safe validation', () => {
    it('returns success=true for valid definition', () => {
      const result = validateServiceDefinitionSafe(minimalService());
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.slug).toBe('test-service');
      }
    });

    it('returns success=false for invalid definition', () => {
      const result = validateServiceDefinitionSafe(minimalService({ slug: 'INVALID SLUG' }));
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toBeDefined();
        expect(result.errors.length).toBeGreaterThan(0);
      }
    });
  });
});

describe('validateCatalog', () => {
  it('accepts a valid catalog', () => {
    const catalog = {
      version: '1.0',
      categories: [
        { slug: 'infra', name: 'Infrastructure', description: 'Core services', order: 1 },
      ],
      services: [{ slug: 'test', path: 'test/service.yaml', featured: true }],
    };

    const result = validateCatalog(catalog);
    expect(result.version).toBe('1.0');
    expect(result.categories).toHaveLength(1);
    expect(result.services).toHaveLength(1);
  });

  it('rejects catalog with invalid service entry', () => {
    const catalog = {
      version: '1.0',
      categories: [],
      services: [{ slug: '', path: 'test.yaml', featured: false }],
    };
    expect(() => validateCatalog(catalog)).toThrow();
  });

  describe('safe validation', () => {
    it('returns success=true for valid catalog', () => {
      const result = validateCatalogSafe({
        version: '1.0',
        categories: [],
        services: [],
      });
      expect(result.success).toBe(true);
    });

    it('returns success=false for invalid catalog', () => {
      const result = validateCatalogSafe({ version: '' });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toBeDefined();
      }
    });
  });
});
