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

import { getOpenBaoClient } from './openbao-factory.js';
import { OpenBaoClient } from './openbao.js';

function plaintextOpenBaoConfig(rootToken: string): string {
  return JSON.stringify({ url: 'http://openbao:8200', token: rootToken });
}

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
      value: plaintextOpenBaoConfig(rootToken),
      encrypted: false,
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
      value: plaintextOpenBaoConfig(rootToken),
      encrypted: false,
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

describe('OpenBaoClient policy scope (F-P2-013)', () => {
  it('writes a policy scoped to only the orchestrator policy, not sys/policies/acl/+', async () => {
    const requests: { path: string; body?: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, options: RequestInit) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/auth/token/lookup-self')) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ data: { policies: ['root'] } }),
          });
        }
        if (path.endsWith('/auth/token/create')) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ auth: { client_token: 'scoped-token' } }),
          });
        }
        if (options.body) {
          requests.push({ path, body: JSON.parse(options.body as string) });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      })
    );

    const client = new OpenBaoClient({ url: 'http://openbao:8200', token: 'root' });
    await client.ensureOrchestratorToken();

    const policyRequest = requests.find((r) =>
      r.path.endsWith('/sys/policies/acl/homelab-orchestrator')
    );
    expect(policyRequest).toBeDefined();
    const policy = (policyRequest!.body as { policy: string }).policy;
    expect(policy).toContain('sys/policies/acl/homelab-orchestrator');
    expect(policy).not.toContain('path "sys/policies/acl/+"');
  });
});

describe('OpenBaoClient VM AppRole hardening (F-P2-020)', () => {
  it('creates an AppRole with single-use SecretID and IP binding', async () => {
    const requests: { path: string; body?: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, options: RequestInit) => {
        const path = new URL(url).pathname;
        if (options.body) {
          requests.push({ path, body: JSON.parse(options.body as string) });
        }
        if (path.endsWith('/role-id')) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ data: { role_id: 'role-1' } }),
          });
        }
        if (path.endsWith('/secret-id')) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ data: { secret_id: 'secret-1' } }),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      })
    );

    const client = new OpenBaoClient({ url: 'http://openbao:8200', token: 'token' });
    await client.createVmAppRole({ serviceId: 'svc-1', vmRole: 'app', vmIp: '10.0.0.5' });

    const roleRequest = requests.find((r) => r.path.endsWith('/auth/approle/role/vm-app-svc-1'));
    expect(roleRequest).toBeDefined();
    const body = roleRequest!.body as Record<string, unknown>;
    expect(body.secret_id_num_uses).toBe(1);
    expect(body.secret_id_bound_cidrs).toEqual(['10.0.0.5/32']);
    expect(body.token_bound_cidrs).toEqual(['10.0.0.5/32']);
  });
});
