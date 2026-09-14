import { describe, it, expect, vi, beforeEach } from 'vitest';
// Static imports for the two functions under test that have no module-level
// cache interaction with the getServiceDefinition scenarios: knip only
// counts static imports as usage, and this module instance stays pristine
// for the catalog lifecycle test (every other test uses a fresh instance
// via resetModules).
import { loadCatalog, loadApplicationsCatalog } from './catalog.js';

// Set the directories before the module under test is imported — catalog.ts
// resolves them at module load.
vi.hoisted(() => {
  process.env.SERVICES_DIR = '/fixtures/services';
  process.env.APPLICATIONS_DIR = '/fixtures/applications';
});

vi.mock('fs/promises', () => ({
  readFile: vi.fn(),
  stat: vi.fn(),
}));

type MockFn = ReturnType<typeof vi.fn>;

// Fresh module per test: catalog.ts keeps module-level mtime caches that
// would leak between tests otherwise.
async function freshCatalog() {
  vi.resetModules();
  const fsp = (await import('fs/promises')) as unknown as {
    readFile: MockFn;
    stat: MockFn;
  };
  const catalog = await import('./catalog.js');
  return { readFileMock: fsp.readFile, statMock: fsp.stat, catalog };
}

function mtimeOf(statMock: MockFn, ms: number) {
  statMock.mockResolvedValue({ mtimeMs: ms } as any);
}

const VALID_SERVICE_YAML = `
slug: test-svc
name: Test Service
displayName: Test Service
description: A fixture service
version: 1.0.0
icon: box
category: development
resources:
  minCores: 1
  minMemoryMB: 512
  minDiskGB: 10
dependencies: []
variables: []
`;

const CATALOG_YAML = `
version: '1'
categories:
  - slug: development
    name: Development
    description: Developer tooling
    order: 1
services:
  - slug: test-svc
    path: ./test-svc
    featured: false
`;

const ENOENT = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });

describe('getServiceDefinition', () => {
  let readFileMock: MockFn;
  let statMock: MockFn;
  let getServiceDefinition: (typeof import('./catalog.js'))['getServiceDefinition'];

  beforeEach(async () => {
    const fresh = await freshCatalog();
    readFileMock = fresh.readFileMock;
    statMock = fresh.statMock;
    getServiceDefinition = fresh.catalog.getServiceDefinition;
    // The vi.mock registry persists across tests: the fns are shared, so
    // call history from earlier tests must be cleared before counting.
    readFileMock.mockClear();
    statMock.mockClear();
    readFileMock.mockImplementation(async (p: string) => {
      if (String(p).includes('/services/test-svc/service.yaml')) return VALID_SERVICE_YAML;
      throw ENOENT;
    });
  });

  it('loads and validates a service definition from the services dir', async () => {
    mtimeOf(statMock, 100);
    const def = await getServiceDefinition('test-svc');
    expect(def?.slug).toBe('test-svc');
    expect(def?.name).toBe('Test Service');
    expect(def?.resources.minCores).toBe(1);
  });

  it('serves subsequent calls from the mtime cache', async () => {
    mtimeOf(statMock, 100);
    await getServiceDefinition('test-svc');
    mtimeOf(statMock, 100); // unchanged
    const def = await getServiceDefinition('test-svc');
    expect(def?.slug).toBe('test-svc');
    // Cache lifecycle: unchanged mtime is served from cache, a bumped
    // mtime triggers a reload.
    const reads = () =>
      readFileMock.mock.calls.filter((c) => String(c[0]).includes('/services/test-svc'));
    mtimeOf(statMock, 100);
    await getServiceDefinition('test-svc');
    expect(reads()).toHaveLength(1);

    // unchanged mtime -> served from cache
    mtimeOf(statMock, 100);
    await getServiceDefinition('test-svc');
    expect(reads()).toHaveLength(1);

    // bumped mtime -> reload
    mtimeOf(statMock, 200);
    await getServiceDefinition('test-svc');
    expect(reads()).toHaveLength(2);
  });

  it('falls back to the applications directory', async () => {
    readFileMock.mockImplementation(async (p: string) => {
      if (String(p).includes('/applications/app-svc/service.yaml')) return VALID_SERVICE_YAML;
      throw ENOENT;
    });
    mtimeOf(statMock, 100);
    const def = await getServiceDefinition('app-svc');
    expect(def?.slug).toBe('test-svc');
  });

  it('returns null when neither directory has the slug', async () => {
    readFileMock.mockRejectedValue(ENOENT);
    mtimeOf(statMock, 100);
    expect(await getServiceDefinition('missing')).toBeNull();
  });

  it('returns null for an invalid definition', async () => {
    readFileMock.mockImplementation(async (p: string) => {
      if (String(p).includes('/services/bad-svc/service.yaml')) return 'slug: BAD SLUG!';
      throw ENOENT;
    });
    mtimeOf(statMock, 100);
    expect(await getServiceDefinition('bad-svc')).toBeNull();
  });
});

describe('loadCatalog / loadApplicationsCatalog', () => {
  let readFileMock: MockFn;
  let statMock: MockFn;

  beforeEach(async () => {
    const fresh = await freshCatalog();
    readFileMock = fresh.readFileMock;
    statMock = fresh.statMock;
    readFileMock.mockClear();
    statMock.mockClear();
    readFileMock.mockImplementation(async (p: string) => {
      if (String(p).endsWith('catalog.yaml')) return CATALOG_YAML;
      throw ENOENT;
    });
  });

  it('loads, validates and caches catalog.yaml by mtime in one lifecycle', async () => {
    const reads = () =>
      readFileMock.mock.calls.filter((c) => String(c[0]).endsWith('catalog.yaml'));
    mtimeOf(statMock, 100);
    const catalog = await loadCatalog();
    expect(catalog.services.map((s) => s.slug)).toContain('test-svc');
    expect(reads()).toHaveLength(1);

    mtimeOf(statMock, 100);
    await loadCatalog();
    expect(reads()).toHaveLength(1);

    mtimeOf(statMock, 300);
    await loadCatalog();
    expect(reads()).toHaveLength(2);
  });

  it('loadApplicationsCatalog tolerates a missing applications catalog', async () => {
    readFileMock.mockRejectedValue(ENOENT);
    mtimeOf(statMock, 100);
    const catalog = await loadApplicationsCatalog();
    expect(catalog.categories).toEqual([]);
    expect(catalog.services).toEqual([]);
  });
});
