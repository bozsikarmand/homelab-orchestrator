import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const execFileMock = vi.hoisted(() =>
  vi.fn((_cmd: string, _args: string[], cb: (e: Error | null, r?: unknown) => void) =>
    cb(null, { stdout: '', stderr: '' })
  )
);

vi.mock('child_process', () => ({ execFile: execFileMock }));

vi.mock('./secrets.js', () => ({
  registerDynamicDatabase: vi.fn().mockResolvedValue(undefined),
  installSecretsAgent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./cloudflare.js', () => ({
  configureServiceDns: vi.fn().mockResolvedValue(undefined),
  installCloudflared: vi.fn().mockResolvedValue(undefined),
  cleanupServiceDns: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./ssh.js', () => ({
  buildSshArgs: vi.fn().mockReturnValue(['-o', 'BatchMode=yes']),
  resolveProviderKeyPath: vi.fn().mockResolvedValue('/tmp/provider-key'),
  PROVIDER_KEY_PATH: '/run/secrets/ssh_key',
}));

vi.mock('../config.js', () => ({
  getConfigService: vi.fn(),
}));

vi.mock('../openbao.js', () => ({
  OpenBaoClient: vi.fn(),
}));

vi.mock('../game-plugins.js', () => ({
  waitForServerReady: vi.fn().mockResolvedValue(true),
  installPlugin: vi.fn().mockResolvedValue({ filename: 'plugin.jar', kind: 'mod' }),
  acceptBluemapDownloadIfPresent: vi.fn().mockResolvedValue(true),
  parsePluginChecksums: vi.fn().mockReturnValue(new Map()),
}));

import { execFile } from 'child_process';
import { registerDynamicDatabase, installSecretsAgent } from './secrets.js';
import { configureServiceDns, installCloudflared } from './cloudflare.js';
import { getConfigService } from '../config.js';
import { OpenBaoClient } from '../openbao.js';
import { waitForServerReady, installPlugin } from '../game-plugins.js';
import { runPostDeployHooks } from './post-deploy.js';

const registerDynamicDatabaseMock = registerDynamicDatabase as unknown as ReturnType<typeof vi.fn>;
const installSecretsAgentMock = installSecretsAgent as unknown as ReturnType<typeof vi.fn>;
const configureServiceDnsMock = configureServiceDns as unknown as ReturnType<typeof vi.fn>;
const installCloudflaredMock = installCloudflared as unknown as ReturnType<typeof vi.fn>;
const getConfigServiceMock = getConfigService as unknown as ReturnType<typeof vi.fn>;
const OpenBaoClientMock = OpenBaoClient as unknown as ReturnType<typeof vi.fn>;
const waitForServerReadyMock = waitForServerReady as unknown as ReturnType<typeof vi.fn>;
const installPluginMock = installPlugin as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  progress: vi.fn().mockResolvedValue(undefined),
  log: vi.fn().mockResolvedValue(undefined),
} as any;

const provider = { type: 'PROXMOX', credentials: {} } as any;
const definition = { slug: 'openbao', name: 'OpenBao' } as any;
const baseArgs = {
  service: { id: 'svc-1', orgId: 'org-1', catalogSlug: 'openbao' } as any,
  definition,
  provider,
  tfvars: {},
  outputs: {},
  ephemeralKeys: new Map([['', { privateKeyPath: '/tmp/k' }]]),
  workspacePath: '/ws/svc-1',
  ipAddress: '10.0.0.5' as string | null,
  serviceConfig: {} as Record<string, unknown>,
  credentials: { collected: {}, generated: {} } as any,
  logger,
};

function call(overrides: Record<string, unknown> = {}) {
  const merged = { ...baseArgs, ...overrides };
  return runPostDeployHooks(
    merged.service,
    merged.definition,
    merged.provider,
    merged.tfvars,
    merged.outputs,
    merged.ephemeralKeys,
    merged.workspacePath,
    merged.ipAddress,
    merged.serviceConfig,
    merged.credentials,
    merged.logger
  );
}

function configService(orgDomain: string | null = 'armands.dev') {
  return {
    getOrgDomain: vi.fn().mockResolvedValue(orgDomain),
    setConfig: vi.fn().mockResolvedValue(undefined),
    getConfig: vi.fn().mockResolvedValue(null),
  };
}

describe('runPostDeployHooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps mockResolvedValue overrides from earlier tests —
    // re-establish the happy-path defaults explicitly.
    getConfigServiceMock.mockReturnValue(configService());
    installSecretsAgentMock.mockResolvedValue(undefined);
    configureServiceDnsMock.mockResolvedValue(undefined);
    installCloudflaredMock.mockResolvedValue(undefined);
    waitForServerReadyMock.mockResolvedValue(true);
    installPluginMock.mockResolvedValue({ filename: 'plugin.jar', kind: 'mod' });
  });

  afterEach(() => {
    delete process.env.ORCHESTRATOR_API_URL;
  });

  it('always registers the dynamic database and installs the agent', async () => {
    await call({ ipAddress: null });
    expect(registerDynamicDatabaseMock).toHaveBeenCalled();
    expect(installSecretsAgentMock).toHaveBeenCalled();
  });

  it('warns but continues when the agent install fails', async () => {
    installSecretsAgentMock.mockRejectedValue(new Error('agent boom'));
    await call();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('agent boom'));
  });

  describe('openbao auto-config', () => {
    const baoDef = { slug: 'openbao', name: 'OpenBao' } as any;

    it('exchanges the root token for a scoped one and stores the config', async () => {
      const setConfig = vi.fn().mockResolvedValue(undefined);
      getConfigServiceMock.mockReturnValue({ ...configService(), setConfig });
      const ensureOrchestratorToken = vi.fn().mockResolvedValue('scoped-token');
      OpenBaoClientMock.mockImplementation(function () {
        return { ensureOrchestratorToken };
      });
      const credentials = {
        collected: { init_output: JSON.stringify({ root_token: 'root-tok' }) },
        generated: {},
      };
      await call({ definition: baoDef, credentials });
      expect(OpenBaoClientMock).toHaveBeenCalledWith({
        url: 'https://10.0.0.5:8200',
        token: 'root-tok',
      });
      expect(setConfig).toHaveBeenCalledWith(
        'secrets.openbao',
        { url: 'https://10.0.0.5:8200', token: 'scoped-token' },
        true
      );
    });

    it('keeps the root token when no scoped token is issued', async () => {
      const setConfig = vi.fn().mockResolvedValue(undefined);
      getConfigServiceMock.mockReturnValue({ ...configService(), setConfig });
      OpenBaoClientMock.mockImplementation(function () {
        return { ensureOrchestratorToken: vi.fn().mockResolvedValue(null) };
      });
      const credentials = {
        collected: { init_output: JSON.stringify({ root_token: 'root-tok' }) },
        generated: {},
      };
      await call({ definition: baoDef, credentials });
      expect(setConfig).toHaveBeenCalledWith(
        'secrets.openbao',
        expect.objectContaining({ token: 'root-tok' }),
        true
      );
    });

    it('warns on unparseable init output without throwing', async () => {
      const credentials = { collected: { init_output: 'not-json' }, generated: {} };
      await call({ definition: baoDef, credentials });
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('OpenBao auto-config'));
    });

    it('does nothing without an IP address', async () => {
      OpenBaoClientMock.mockClear();
      await call({ definition: baoDef, ipAddress: null });
      expect(OpenBaoClientMock).not.toHaveBeenCalled();
    });
  });

  describe('keycloak auto-config', () => {
    const kcDef = { slug: 'keycloak', name: 'Keycloak' } as any;

    it('pre-configures auth with the org domain issuer', async () => {
      const setConfig = vi.fn().mockResolvedValue(undefined);
      getConfigServiceMock.mockReturnValue({ ...configService('armands.dev'), setConfig });
      const credentials = { collected: {}, generated: { admin_password: 'pw' } };
      await call({ definition: kcDef, credentials });
      expect(setConfig).toHaveBeenCalledWith(
        'auth.keycloak',
        expect.objectContaining({
          issuerUrl: 'https://auth.armands.dev/realms/homelab',
          adminPassword: 'pw',
        }),
        true
      );
    });

    it('falls back to the IP-based issuer without an org domain', async () => {
      const setConfig = vi.fn().mockResolvedValue(undefined);
      getConfigServiceMock.mockReturnValue({ ...configService(null), setConfig });
      const credentials = { collected: {}, generated: { admin_password: 'pw' } };
      await call({ definition: kcDef, credentials });
      expect(setConfig).toHaveBeenCalledWith(
        'auth.keycloak',
        expect.objectContaining({ issuerUrl: 'http://10.0.0.5:8080/realms/homelab' }),
        true
      );
    });

    it('skips without a stored admin password', async () => {
      const setConfig = vi.fn().mockResolvedValue(undefined);
      getConfigServiceMock.mockReturnValue({ ...configService(), setConfig });
      await call({ definition: kcDef, credentials: { collected: {}, generated: {} } });
      expect(setConfig).not.toHaveBeenCalled();
    });
  });

  describe('traefik auto-config', () => {
    const tfDef = { slug: 'traefik', name: 'Traefik' } as any;

    it('pushes the orchestrator route and installs cloudflared', async () => {
      process.env.ORCHESTRATOR_API_URL = 'https://orch.armands.dev/api';
      await call({ definition: tfDef });
      const sshCalls = execFileMock.mock.calls.filter((c) => c[0] === 'ssh');
      expect(sshCalls).toHaveLength(2);
      expect(sshCalls[0][1].join(' ')).toContain('/etc/traefik/traefik.yml');
      expect(sshCalls[1][1].join(' ')).toContain('orchestrator.armands.dev');
      expect(installCloudflaredMock).toHaveBeenCalled();
    });

    it('strips a trailing /api from the orchestrator URL', async () => {
      process.env.ORCHESTRATOR_API_URL = 'https://orch.armands.dev/api/';
      await call({ definition: tfDef });
      const sshCalls = execFileMock.mock.calls.filter((c) => c[0] === 'ssh');
      expect(sshCalls[1][1].join(' ')).toContain('- url: https://orch.armands.dev');
    });

    it('skips with a warning when the org domain is missing or invalid', async () => {
      process.env.ORCHESTRATOR_API_URL = 'https://orch.armands.dev';
      getConfigServiceMock.mockReturnValue(configService(null));
      await call({ definition: tfDef });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('invalid or missing org domain')
      );
      expect(execFileMock.mock.calls.filter((c) => c[0] === 'ssh')).toHaveLength(0);
    });

    it('does nothing when the orchestrator URL is unset', async () => {
      await call({ definition: tfDef });
      expect(execFileMock.mock.calls.filter((c) => c[0] === 'ssh')).toHaveLength(0);
    });

    it('warns when cloudflared setup fails but keeps the job alive', async () => {
      process.env.ORCHESTRATOR_API_URL = 'https://orch.armands.dev';
      installCloudflaredMock.mockRejectedValue(new Error('tunnel down'));
      await call({ definition: tfDef });
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('tunnel down'));
    });
  });

  describe('cloudflare DNS for regular services', () => {
    it('configures DNS for non-traefik services with an IP', async () => {
      await call();
      expect(configureServiceDnsMock).toHaveBeenCalledWith(
        baseArgs.service,
        definition,
        '10.0.0.5',
        logger
      );
    });

    it('skips DNS without an IP or when the service opts out', async () => {
      await call({ ipAddress: null });
      expect(configureServiceDnsMock).not.toHaveBeenCalled();

      vi.clearAllMocks();
      await call({ definition: { ...definition, skipCloudflareDns: true } });
      expect(configureServiceDnsMock).not.toHaveBeenCalled();
    });

    it('surfaces DNS failures as warnings only', async () => {
      configureServiceDnsMock.mockRejectedValue(new Error('cf boom'));
      await call();
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('cf boom'));
    });
  });

  describe('game-server plugins', () => {
    const gsService = { id: 'svc-1', orgId: 'org-1', catalogSlug: 'game-server' } as any;

    it('does nothing when no plugins are picked', async () => {
      await call({ service: gsService });
      expect(waitForServerReadyMock).not.toHaveBeenCalled();
      expect(installPluginMock).not.toHaveBeenCalled();
    });

    it('installs picked spiget and modrinth plugins after the server is ready', async () => {
      await call({
        service: gsService,
        serviceConfig: { spiget_plugins: '1, 2', modrinth_projects: 'bluemap' },
      });
      expect(waitForServerReadyMock).toHaveBeenCalled();
      expect(installPluginMock).toHaveBeenCalledTimes(3);
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('Installed spiget:1'));
    });

    it('warns and skips install when the first boot never finishes', async () => {
      waitForServerReadyMock.mockResolvedValue(false);
      await call({
        service: gsService,
        serviceConfig: { spiget_plugins: '1' },
      });
      expect(installPluginMock).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('first boot'));
    });

    it('keeps installing the remaining plugins when one fails', async () => {
      installPluginMock.mockRejectedValueOnce(new Error('bad plugin'));
      await call({
        service: gsService,
        serviceConfig: { spiget_plugins: '1,2' },
      });
      expect(installPluginMock).toHaveBeenCalledTimes(2);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('bad plugin'));
    });
  });
});
