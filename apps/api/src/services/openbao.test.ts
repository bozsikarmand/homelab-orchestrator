import { vi, describe, it, expect, afterAll } from 'vitest';

const mockSetConfig = vi.fn();
const mockDeleteConfig = vi.fn();
const mockFindUnique = vi.fn();

vi.mock('./config.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    getConfigService: vi.fn().mockReturnValue({
      getConfig: vi.fn().mockResolvedValue(null),
      setConfig: (...args: unknown[]) => mockSetConfig(...args),
      deleteConfig: (...args: unknown[]) => mockDeleteConfig(...args),
    }),
  };
});

vi.mock('../repositories/systemConfig.js', () => ({
  systemConfigRepository: {
    findUnique: (...args: unknown[]) => mockFindUnique(...args),
  },
}));

vi.mock('../repositories/service.js', () => ({
  serviceRepository: {
    findFirst: vi.fn().mockResolvedValue(null),
  },
}));

import { getOpenBaoClient } from './openbao.js';
import { encrypt } from './config.js';

beforeEach(() => {
  vi.clearAllMocks();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('getOpenBaoClient root-token handling (F-P2d-008)', () => {
  it('stores only the scoped token, never the root token', async () => {
    const rootToken = 'root-token';
    const scopedToken = 'scoped-token';
    mockFindUnique.mockResolvedValue({
      key: 'secrets.openbao',
      value: encrypt(JSON.stringify({ url: 'http://openbao:8200', token: rootToken })),
      encrypted: true,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/auth/token/lookup-self')) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ data: { policies: ['root'] } }),
          });
        }
        if (path.endsWith('/sys/policies/acl/homelab-orchestrator')) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
        }
        if (path.endsWith('/auth/token/create')) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ auth: { client_token: scopedToken } }),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      })
    );

    await getOpenBaoClient();

    expect(mockSetConfig).toHaveBeenCalledWith(
      'secrets.openbao',
      expect.objectContaining({
        url: 'http://openbao:8200',
        token: scopedToken,
      }),
      true
    );
    const stored = mockSetConfig.mock.calls[0][1];
    expect(stored.token).not.toBe(rootToken);
  });

  it('fails closed when the root token cannot be narrowed (F-P2-004)', async () => {
    const rootToken = 'root-token';
    mockFindUnique.mockResolvedValue({
      key: 'secrets.openbao',
      value: encrypt(JSON.stringify({ url: 'http://openbao:8200', token: rootToken })),
      encrypted: true,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/auth/token/lookup-self')) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ data: { policies: ['root'] } }),
          });
        }
        if (path.endsWith('/sys/policies/acl/homelab-orchestrator')) {
          // Simulate a policy write failure (e.g. insufficient rights)
          return Promise.resolve({
            ok: false,
            status: 403,
            text: () => Promise.resolve('permission denied'),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      })
    );

    const client = await getOpenBaoClient();

    expect(client).toBeNull();
    expect(mockDeleteConfig).toHaveBeenCalledWith('secrets.openbao');
    expect(mockSetConfig).not.toHaveBeenCalled();
  });
});
