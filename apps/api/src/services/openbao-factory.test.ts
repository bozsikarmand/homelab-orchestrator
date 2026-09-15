import { vi, describe, it, expect, beforeEach } from 'vitest';

const baoClientMock = vi.hoisted(() =>
  vi.fn(function () {
    return undefined;
  })
);

vi.mock('./openbao.js', () => ({
  OpenBaoClient: baoClientMock,
}));

const configStore = vi.hoisted(() => new Map<string, { value: string; encrypted: boolean }>());

vi.mock('./config.js', () => ({
  getConfigService: () => ({
    getConfig: async (key: string) => configStore.get(key)?.value ?? null,
    setConfig: async (key: string, value: unknown, encrypted = false) => {
      configStore.set(key, { value: value as string, encrypted });
    },
    deleteConfig: async (key: string) => {
      configStore.delete(key);
    },
    getOrgDomain: async () => 'example.com',
  }),
  decryptAsync: vi.fn(async (v: string) => v),
  encryptAsync: vi.fn(),
  ConfigService: class {},
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findFirst']),
}));
vi.mock('../repositories/systemConfig.js', () => ({
  systemConfigRepository: repoMockH(['findUnique']),
}));

import { serviceRepository } from '../repositories/service.js';
import { systemConfigRepository } from '../repositories/systemConfig.js';
import { getOpenBaoClient } from './openbao-factory.js';

const services = serviceRepository as any;
const systemConfig = systemConfigRepository as any;

beforeEach(() => {
  vi.clearAllMocks();
  configStore.clear();
});

describe('getOpenBaoClient factory', () => {
  it('returns null when nothing is configured and no service exists', async () => {
    systemConfig.findUnique.mockResolvedValue(null);
    services.findFirst.mockResolvedValue(null);

    await expect(getOpenBaoClient()).resolves.toBeNull();
  });

  it('mints and persists a scoped token when the stored token is root', async () => {
    systemConfig.findUnique.mockResolvedValue({
      key: 'secrets.openbao',
      value: JSON.stringify({ url: 'http://bao:8200', token: 'root-tok' }),
      encrypted: false,
    });
    baoClientMock.mockImplementation(function (this: any, cfg: any) {
      return {
        config: cfg,
        ensureOrchestratorToken: vi.fn().mockResolvedValue('scoped-tok'),
      };
    });

    const client = await getOpenBaoClient();

    expect(client).not.toBeNull();
    const stored = configStore.get('secrets.openbao');
    expect(stored).toBeDefined();
    expect(stored!.encrypted).toBe(true);
    expect(stored!.value).toEqual({ url: 'http://bao:8200', token: 'scoped-tok' });
  });

  it('fails closed and clears the config when scoping fails', async () => {
    systemConfig.findUnique.mockResolvedValue({
      key: 'secrets.openbao',
      value: JSON.stringify({ url: 'http://bao:8200', token: 'root-tok' }),
      encrypted: false,
    });
    baoClientMock.mockImplementation(function () {
      return {
        ensureOrchestratorToken: vi.fn().mockRejectedValue(new Error('acl denied')),
      };
    });

    await expect(getOpenBaoClient()).resolves.toBeNull();
    expect(configStore.has('secrets.openbao')).toBe(false);
  });

  it('keeps an already-scoped token without rewriting the config', async () => {
    systemConfig.findUnique.mockResolvedValue({
      key: 'secrets.openbao',
      value: JSON.stringify({ url: 'http://bao:8200', token: 'scoped-tok' }),
      encrypted: false,
    });
    baoClientMock.mockImplementation(function (cfg: any) {
      return {
        config: cfg,
        ensureOrchestratorToken: vi.fn().mockResolvedValue(null),
      };
    });

    const client = await getOpenBaoClient();

    expect(client).not.toBeNull();
    expect(configStore.has('secrets.openbao')).toBe(false); // untouched
  });

  it('decrypts legacy encrypted configs before parsing', async () => {
    systemConfig.findUnique.mockResolvedValue({
      key: 'secrets.openbao',
      value: JSON.stringify({ url: 'http://bao:8200', token: 'tok' }),
      encrypted: true,
    });
    baoClientMock.mockImplementation(function () {
      return { ensureOrchestratorToken: vi.fn().mockResolvedValue(null) };
    });

    const client = await getOpenBaoClient();
    expect(client).not.toBeNull();
  });

  it('falls back to auto-detection for transit-prefixed configs', async () => {
    systemConfig.findUnique.mockResolvedValue({
      key: 'secrets.openbao',
      value: 'transit:gibberish',
      encrypted: false,
    });
    services.findFirst.mockResolvedValue(null);

    await expect(getOpenBaoClient()).resolves.toBeNull();
    expect(services.findFirst).toHaveBeenCalled(); // auto-detect attempted
  });

  it('auto-detects from a running openbao service and prefers the internal URL', async () => {
    systemConfig.findUnique.mockResolvedValue(null);
    configStore.set('secrets.cfaccess', {
      value: JSON.stringify({ cfAccessClientId: 'id', cfAccessClientSecret: 'sec' }),
      encrypted: true,
    });
    services.findFirst.mockResolvedValue({
      orgId: 'org-1',
      ipAddress: '10.0.0.2',
      outputs: { api_addr: 'http://10.0.0.2:8200' },
      credentials: JSON.stringify({ init_output: JSON.stringify({ root_token: 'auto-tok' }) }),
    });

    const instances: any[] = [];
    baoClientMock.mockImplementation(function (cfg: any) {
      const instance = {
        // snapshot — the factory mutates cfg.token after scoping
        config: { ...cfg },
        healthCheck: vi.fn().mockResolvedValue({ healthy: true }),
        ensureOrchestratorToken: vi.fn().mockResolvedValue('scoped-tok'),
      };
      instances.push(instance);
      return instance;
    });

    const client = await getOpenBaoClient();

    expect(client).not.toBeNull();
    // first instance probes the internal URL with the root token...
    expect(instances[0].config.url).toBe('http://10.0.0.2:8200');
    expect(instances[0].config.token).toBe('auto-tok');
    // ...the returned client carries the minted scoped token
    expect(instances[1].config.token).toBe('scoped-tok');
    expect(configStore.get('secrets.openbao')?.value).toEqual(
      expect.objectContaining({ url: 'http://10.0.0.2:8200', token: 'scoped-tok' })
    );
  });

  it('auto-detection without service credentials returns null', async () => {
    systemConfig.findUnique.mockResolvedValue(null);
    services.findFirst.mockResolvedValue({ orgId: 'org-1', credentials: null });

    await expect(getOpenBaoClient()).resolves.toBeNull();
  });
});
