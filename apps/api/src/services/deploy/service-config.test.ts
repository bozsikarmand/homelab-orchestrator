import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../config.js', () => ({
  getConfigService: vi.fn(),
}));

vi.mock('../secrets-manager.js', () => ({
  getSecretsManager: vi.fn(),
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: {
    findFirst: vi.fn(),
  },
}));

vi.mock('./gitlab-ce.js', () => ({
  configureKeycloakOidcForGitlab: vi.fn(),
  fetchGitlabRunnerToken: vi.fn(),
}));

import { getConfigService } from '../config.js';
import { fetchGitlabRunnerToken } from './gitlab-ce.js';
import { resolveServiceConfig } from './service-config.js';

const fetchGitlabRunnerTokenMock = fetchGitlabRunnerToken as unknown as ReturnType<typeof vi.fn>;
const getConfigServiceMock = getConfigService as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
} as any;

function gitlabRunnerService(config: Record<string, unknown>) {
  return {
    id: 'svc-runner',
    orgId: 'org-1',
    catalogSlug: 'gitlab-runner',
    config,
  } as any;
}

const definition = { name: 'GitLab Runner', dependencies: [] } as any;

describe('resolveServiceConfig — gitlab-runner', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getConfigServiceMock.mockReturnValue({
      getConfig: vi.fn().mockResolvedValue(undefined),
      getOrgSettings: vi.fn().mockResolvedValue({}),
    });
  });

  it('uses an explicitly configured GitLab instance without CE discovery', async () => {
    fetchGitlabRunnerTokenMock.mockResolvedValue({
      token: 'should-not-be-used',
      gitlabUrl: 'http://gitlab-ce.internal:8080',
    });

    const { serviceConfig } = await resolveServiceConfig(
      gitlabRunnerService({
        gitlab_url: 'https://gitlab.com',
        runner_token: 'glrt-project-token',
      }),
      definition,
      logger
    );

    expect(serviceConfig.gitlab_url).toBe('https://gitlab.com');
    expect(serviceConfig.runner_token).toBe('glrt-project-token');
    expect(fetchGitlabRunnerTokenMock).not.toHaveBeenCalled();
  });

  it('warns when gitlab_url is set but runner_token is missing', async () => {
    const { serviceConfig } = await resolveServiceConfig(
      gitlabRunnerService({ gitlab_url: 'https://gitlab.com' }),
      definition,
      logger
    );

    expect(serviceConfig.runner_token).toBeUndefined();
    expect(fetchGitlabRunnerTokenMock).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('runner_token'));
  });

  it('auto-discovers a GitLab CE service when no explicit instance is configured', async () => {
    fetchGitlabRunnerTokenMock.mockResolvedValue({
      token: 'ce-runner-token',
      gitlabUrl: 'http://192.168.100.201:8080',
    });

    const { serviceConfig } = await resolveServiceConfig(
      gitlabRunnerService({}),
      definition,
      logger
    );

    expect(fetchGitlabRunnerTokenMock).toHaveBeenCalledOnce();
    expect(serviceConfig.runner_token).toBe('ce-runner-token');
    expect(serviceConfig.gitlab_url).toBe('http://192.168.100.201:8080');
  });

  it('leaves a user-provided runner_token alone during CE discovery', async () => {
    const { serviceConfig } = await resolveServiceConfig(
      gitlabRunnerService({ runner_token: 'manual-token' }),
      definition,
      logger
    );

    expect(fetchGitlabRunnerTokenMock).not.toHaveBeenCalled();
    expect(serviceConfig.runner_token).toBe('manual-token');
  });
});
