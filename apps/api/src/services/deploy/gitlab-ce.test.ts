import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('undici', () => ({
  fetch: vi.fn(),
  Agent: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { findUnique: vi.fn(), findFirst: vi.fn() },
}));

vi.mock('../secrets-manager.js', () => ({
  getSecretsManager: vi.fn(),
}));

import { fetch as undiciFetch } from 'undici';
import { serviceRepository } from '../../repositories/service.js';
import { getSecretsManager } from '../secrets-manager.js';
import { configureKeycloakOidcForGitlab, fetchGitlabRunnerToken } from './gitlab-ce.js';

const fetchMock = undiciFetch as unknown as ReturnType<typeof vi.fn>;
const findUniqueMock = serviceRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
const findFirstMock = serviceRepository.findFirst as unknown as ReturnType<typeof vi.fn>;
const getSecretsManagerMock = getSecretsManager as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  log: vi.fn().mockResolvedValue(undefined),
} as any;

const keycloakService = {
  id: 'kc-1',
  name: 'Keycloak',
  ipAddress: '10.0.0.2',
  outputs: { admin_url: 'https://kc.internal:8443' },
  status: 'RUNNING',
};

function jsonRes(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}

function secretsMgr(overrides: Record<string, unknown> = {}) {
  return {
    backend: 'openbao',
    readServiceSecrets: vi.fn().mockResolvedValue({}),
    writeServiceSecrets: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

let clientListCalls = 0;

function keycloakApiHappy() {
  clientListCalls = 0;
  fetchMock.mockImplementation((url: string) => {
    const u = String(url);
    if (u.includes('/protocol/openid-connect/token')) {
      return Promise.resolve(jsonRes(200, { access_token: 'admin-token' }));
    }
    if (u.includes('/admin/realms/homelab/clients') && !u.includes('/client-secret')) {
      clientListCalls += 1;
      // first list: empty -> triggers create; second list: created client
      return Promise.resolve(jsonRes(200, clientListCalls === 1 ? [] : [{ id: 'client-1' }]));
    }
    if (u.includes('/client-secret')) {
      return Promise.resolve(jsonRes(200, { value: 'oidc-client-secret' }));
    }
    if (u.endsWith('/admin/realms/homelab/clients')) {
      return Promise.resolve(jsonRes(201, { id: 'client-1' }));
    }
    return Promise.resolve(jsonRes(404, {}));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getSecretsManagerMock.mockResolvedValue(secretsMgr());
});

describe('configureKeycloakOidcForGitlab', () => {
  const options = {
    orgId: 'org-1',
    serviceId: 'gl-1',
    gitlabDomain: 'gitlab.armands.dev',
    logger,
  };

  it('warns and returns null without a running Keycloak service', async () => {
    findUniqueMock.mockResolvedValue(null);
    findFirstMock.mockResolvedValue(null);
    expect(await configureKeycloakOidcForGitlab(options)).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('No running Keycloak'));
  });

  it('returns null without a secrets manager', async () => {
    findFirstMock.mockResolvedValue(keycloakService);
    getSecretsManagerMock.mockResolvedValue(null);
    expect(await configureKeycloakOidcForGitlab(options)).toBeNull();
  });

  it('returns null without Keycloak admin credentials', async () => {
    findFirstMock.mockResolvedValue(keycloakService);
    getSecretsManagerMock.mockResolvedValue(
      secretsMgr({ readServiceSecrets: vi.fn().mockResolvedValue({ admin_user: 'admin' }) })
    );
    expect(await configureKeycloakOidcForGitlab(options)).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('admin password'));
  });

  it('creates the OIDC client and stores the merged secrets', async () => {
    findFirstMock.mockResolvedValue(keycloakService);
    const mgr = secretsMgr({
      readServiceSecrets: vi
        .fn()
        .mockResolvedValueOnce({ admin_user: 'admin', admin_password: 'pw' })
        .mockResolvedValueOnce({ existing: 'value' }),
    });
    getSecretsManagerMock.mockResolvedValue(mgr);
    keycloakApiHappy();

    const secret = await configureKeycloakOidcForGitlab(options);
    expect(secret).toBe('oidc-client-secret');
    expect(mgr.writeServiceSecrets).toHaveBeenCalledWith('gitlab-ce', 'gl-1', {
      existing: 'value',
      keycloak_client_secret: 'oidc-client-secret',
      keycloak_issuer_url: 'https://kc.internal:8443/realms/homelab',
    });
  });

  it('uses the preferred Keycloak service id when given', async () => {
    findUniqueMock.mockResolvedValue(keycloakService);
    const mgr = secretsMgr({
      readServiceSecrets: vi
        .fn()
        .mockResolvedValueOnce({ admin_user: 'admin', admin_password: 'pw' })
        .mockResolvedValue({}),
    });
    getSecretsManagerMock.mockResolvedValue(mgr);
    keycloakApiHappy();
    await configureKeycloakOidcForGitlab({ ...options, keycloakServiceId: 'kc-9' });
    expect(findUniqueMock).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'kc-9' } }));
  });

  it('warns and returns null when the admin API fails', async () => {
    findFirstMock.mockResolvedValue(keycloakService);
    getSecretsManagerMock.mockResolvedValue(
      secretsMgr({
        readServiceSecrets: vi
          .fn()
          .mockResolvedValue({ admin_user: 'admin', admin_password: 'pw' }),
      })
    );
    fetchMock.mockResolvedValue(jsonRes(503, 'down'));
    expect(await configureKeycloakOidcForGitlab(options)).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to configure'));
  });
});

describe('fetchGitlabRunnerToken', () => {
  it('warns and returns null without a running GitLab CE service', async () => {
    findUniqueMock.mockResolvedValue(null);
    findFirstMock.mockResolvedValue(null);
    expect(await fetchGitlabRunnerToken({ orgId: 'org-1', logger })).toBeNull();
  });

  it('returns null without a runner token in the service secrets', async () => {
    findFirstMock.mockResolvedValue({ id: 'gl-1', name: 'GitLab', ipAddress: '10.0.0.3' });
    getSecretsManagerMock.mockResolvedValue(
      secretsMgr({ readServiceSecrets: vi.fn().mockResolvedValue({ admin_password: 'x' }) })
    );
    expect(await fetchGitlabRunnerToken({ orgId: 'org-1', logger })).toBeNull();
  });

  it('returns the token with the internal GitLab URL', async () => {
    findFirstMock.mockResolvedValue({ id: 'gl-1', name: 'GitLab', ipAddress: '10.0.0.3' });
    getSecretsManagerMock.mockResolvedValue(
      secretsMgr({
        readServiceSecrets: vi.fn().mockResolvedValue({ runner_token: 'rt-1' }),
      })
    );
    expect(await fetchGitlabRunnerToken({ orgId: 'org-1', logger })).toEqual({
      token: 'rt-1',
      gitlabUrl: 'http://10.0.0.3:8080',
    });
  });

  it('falls back to the conventional IP when the service has none', async () => {
    findFirstMock.mockResolvedValue({ id: 'gl-1', name: 'GitLab', ipAddress: null });
    getSecretsManagerMock.mockResolvedValue(
      secretsMgr({
        readServiceSecrets: vi.fn().mockResolvedValue({ runner_token: 'rt-2' }),
      })
    );
    expect(await fetchGitlabRunnerToken({ orgId: 'org-1', logger })).toEqual({
      token: 'rt-2',
      gitlabUrl: 'http://192.168.100.201:8080',
    });
  });
});
