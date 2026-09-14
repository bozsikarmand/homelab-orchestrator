import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type ExecCb = (e: Error | null, r?: unknown) => void;
const execFileMock = vi.hoisted(() =>
  vi.fn((_cmd: string, _args: string[], _opts: unknown, cb: ExecCb) =>
    cb(null, { stdout: '', stderr: '' })
  )
);

vi.mock('child_process', () => ({ execFile: execFileMock }));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { findFirst: vi.fn() },
}));

vi.mock('../openbao-database.js', () => ({
  getOpenBaoDatabaseService: vi.fn(),
}));

vi.mock('../secret-rotation.js', () => ({
  getSecretRotationService: vi.fn(),
}));

import { execFile } from 'child_process';
import { serviceRepository } from '../../repositories/service.js';
import { getOpenBaoDatabaseService } from '../openbao-database.js';
import { getSecretRotationService } from '../secret-rotation.js';
import { OpenBaoSecretsManager } from './openbao.js';

const findFirstMock = serviceRepository.findFirst as unknown as ReturnType<typeof vi.fn>;
const getDbServiceMock = getOpenBaoDatabaseService as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
} as any;

function client(overrides: Record<string, unknown> = {}) {
  return {
    healthCheck: vi.fn().mockResolvedValue({ healthy: true, version: '2.5.1' }),
    readServiceSecrets: vi.fn().mockResolvedValue({ a: '1' }),
    writeServiceSecrets: vi.fn().mockResolvedValue(undefined),
    deleteServiceSecrets: vi.fn().mockResolvedValue(undefined),
    createVmAppRole: vi.fn().mockResolvedValue({ roleId: 'role-1', secretId: 'secret-1' }),
    deleteVmAppRole: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const installParams = {
  serviceId: 'svc-1',
  serviceSlug: 'openbao',
  vmRole: 'db',
  vmIp: '10.0.0.5',
  sshArgs: ['-o', 'BatchMode=yes'],
  templates: [] as Array<{ name: string; field: string; destination: string; perms?: string }>,
  openbaoAddr: 'https://10.0.0.9:8200',
  logger,
};

function sshCommands() {
  return (execFile as unknown as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => c[0] === 'ssh')
    .map((c) => c[1][c[1].length - 1] as string);
}

describe('OpenBaoSecretsManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.OPENBAO_TLS_SKIP_VERIFY;
    delete process.env.OPENBAO_CA_CERT_PATH;
  });

  afterEach(() => {
    delete process.env.OPENBAO_TLS_SKIP_VERIFY;
    delete process.env.OPENBAO_CA_CERT_PATH;
  });

  it('advertises the full capability set', () => {
    const m = new OpenBaoSecretsManager(client() as any);
    expect(m.backend).toBe('openbao');
    expect(m.capabilities).toEqual({
      databaseEngine: true,
      agentTemplates: true,
      transitEncryption: true,
      tokenRotation: true,
    });
  });

  it('delegates the KV operations and health check to the client', async () => {
    const c = client();
    const m = new OpenBaoSecretsManager(c as any);
    expect(await m.healthCheck()).toEqual({ healthy: true, version: '2.5.1' });
    expect(await m.readServiceSecrets('openbao', 'svc-1')).toEqual({ a: '1' });
    await m.writeServiceSecrets('openbao', 'svc-1', { x: 'y' });
    await m.deleteServiceSecrets('openbao', 'svc-1');
    expect(c.writeServiceSecrets).toHaveBeenCalledWith('openbao', 'svc-1', { x: 'y' });
    expect(c.deleteServiceSecrets).toHaveBeenCalledWith('openbao', 'svc-1');
  });

  describe('installAgent', () => {
    it('refuses to install when OpenBao is unhealthy', async () => {
      const c = client({ healthCheck: vi.fn().mockResolvedValue({ healthy: false }) });
      await expect(
        new OpenBaoSecretsManager(c as any).installAgent(installParams as any)
      ).rejects.toThrow(/not healthy/);
    });

    it('requires the OpenBao address', async () => {
      await expect(
        new OpenBaoSecretsManager(client() as any).installAgent({
          ...installParams,
          openbaoAddr: undefined,
        } as any)
      ).rejects.toThrow(/address is required/);
    });

    it('installs the binary, user, credentials and base config without templates', async () => {
      const m = new OpenBaoSecretsManager(client() as any);
      await m.installAgent(installParams as any);
      const cmds = sshCommands();
      expect(cmds.length).toBeGreaterThanOrEqual(5);
      expect(cmds[0]).toContain('openbao/releases/download/v2.5.1/');
      expect(cmds[1]).toContain('useradd');
      expect(cmds[2]).toContain('/etc/openbao-agent/role-id');
      expect(cmds[3]).toContain('agent.hcl');
      expect(cmds.some((c) => c.includes('systemctl'))).toBe(true);
      // no template work without templates
      expect(cmds.some((c) => c.includes('templates'))).toBe(false);
    });

    it('renders the CA cert path when configured', async () => {
      process.env.OPENBAO_CA_CERT_PATH = '/etc/ssl/bao.crt';
      const m = new OpenBaoSecretsManager(client() as any);
      await m.installAgent(installParams as any);
      expect(sshCommands()[3]).toContain('ca_cert = "/etc/ssl/bao.crt"');
    });

    it('renders tls_skip_verify when no CA cert is configured', async () => {
      const m = new OpenBaoSecretsManager(client() as any);
      await m.installAgent(installParams as any);
      expect(sshCommands()[3]).toContain('tls_skip_verify = false');
    });

    it('registers templates and appends stanzas to the agent config', async () => {
      const m = new OpenBaoSecretsManager(client() as any);
      await m.installAgent({
        ...installParams,
        templates: [
          {
            name: 'wallet',
            field: 'db_password',
            destination: '/etc/app/wallet.txt',
            perms: '0600',
          },
        ],
      } as any);
      const cmds = sshCommands();
      expect(cmds.some((c) => c.includes('templates/wallet.tpl'))).toBe(true);
      expect(cmds.some((c) => c.includes('destination = "/etc/app/wallet.txt"'))).toBe(true);
      expect(cmds.some((c) => c.includes('.Data.data.db_password'))).toBe(true);
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Registered OpenBao Agent template wallet')
      );
    });
  });

  describe('prepareAgentCredentials', () => {
    it('throws when OpenBao is unhealthy', async () => {
      const c = client({ healthCheck: vi.fn().mockResolvedValue({ healthy: false }) });
      await expect(
        new OpenBaoSecretsManager(c as any).prepareAgentCredentials({
          serviceId: 'svc-1',
          vmRole: 'db',
          vmIp: '10.0.0.5',
        })
      ).rejects.toThrow(/not healthy/);
    });

    it('returns null when no running OpenBao service exists', async () => {
      findFirstMock.mockResolvedValue(null);
      const result = await new OpenBaoSecretsManager(client() as any).prepareAgentCredentials({
        serviceId: 'svc-1',
        vmRole: 'db',
        vmIp: '10.0.0.5',
      });
      expect(result).toBeNull();
    });

    it('prefers the api_addr output in string form', async () => {
      findFirstMock.mockResolvedValue({
        outputs: { api_addr: 'https://bao.internal:8200' },
        ipAddress: '10.0.0.9',
      });
      const result = await new OpenBaoSecretsManager(client() as any).prepareAgentCredentials({
        serviceId: 'svc-1',
        vmRole: 'db',
        vmIp: '10.0.0.5',
      });
      expect(result).toEqual({
        roleId: 'role-1',
        secretId: 'secret-1',
        openbaoAddr: 'https://bao.internal:8200',
      });
    });

    it('unwraps the terraform object form of api_addr', async () => {
      findFirstMock.mockResolvedValue({
        outputs: { api_addr: { value: 'https://bao:8200' } },
        ipAddress: null,
      });
      const result = await new OpenBaoSecretsManager(client() as any).prepareAgentCredentials({
        serviceId: 'svc-1',
        vmRole: 'web',
        vmIp: '10.0.0.6',
      });
      expect(result?.openbaoAddr).toBe('https://bao:8200');
    });

    it('falls back to the service IP and returns null without any address', async () => {
      findFirstMock.mockResolvedValue({ outputs: {}, ipAddress: '10.0.0.9' });
      const result = await new OpenBaoSecretsManager(client() as any).prepareAgentCredentials({
        serviceId: 'svc-1',
        vmRole: 'db',
        vmIp: '10.0.0.5',
      });
      expect(result?.openbaoAddr).toBe('https://10.0.0.9:8200');

      findFirstMock.mockResolvedValue({ outputs: {}, ipAddress: null });
      expect(
        await new OpenBaoSecretsManager(client() as any).prepareAgentCredentials({
          serviceId: 'svc-1',
          vmRole: 'db',
          vmIp: '10.0.0.5',
        })
      ).toBeNull();
    });
  });

  describe('cleanupAgent', () => {
    it('deletes the AppRole for every VM role', async () => {
      const c = client();
      await new OpenBaoSecretsManager(c as any).cleanupAgent('svc-1');
      expect(c.deleteVmAppRole).toHaveBeenCalledTimes(4);
      for (const role of ['db', 'web', 'proxy', 'app']) {
        expect(c.deleteVmAppRole).toHaveBeenCalledWith('svc-1', role);
      }
    });
  });

  describe('database engine integration', () => {
    it('registers oracle and postgres databases', async () => {
      const registerOracleDb = vi.fn().mockResolvedValue(undefined);
      const registerPostgresDb = vi.fn().mockResolvedValue(undefined);
      getDbServiceMock.mockResolvedValue({ registerOracleDb, registerPostgresDb });
      const m = new OpenBaoSecretsManager(client() as any);

      await m.registerDatabase({
        serviceId: 'svc-1',
        dbType: 'oracle',
        host: '10.0.0.11',
        port: 1521,
        serviceName: 'FREEPDB1',
        adminUsername: 'SYS',
        adminPassword: 'pw',
      });
      expect(registerOracleDb).toHaveBeenCalledWith(
        expect.objectContaining({ serviceId: 'svc-1', host: '10.0.0.11', sysPassword: 'pw' })
      );

      await m.registerDatabase({
        serviceId: 'svc-2',
        dbType: 'postgres',
        host: '10.0.0.12',
        port: 5432,
        database: 'appdb',
        adminUsername: 'postgres',
        adminPassword: 'pw2',
      });
      expect(registerPostgresDb).toHaveBeenCalledWith(
        expect.objectContaining({ serviceId: 'svc-2', database: 'appdb', password: 'pw2' })
      );
    });

    it('throws when the database engine is unavailable', async () => {
      getDbServiceMock.mockResolvedValue(null);
      await expect(
        new OpenBaoSecretsManager(client() as any).registerDatabase({
          serviceId: 'svc-1',
          dbType: 'oracle',
          host: 'h',
          port: 1521,
          adminUsername: 'SYS',
          adminPassword: 'pw',
        })
      ).rejects.toThrow(/not available/);
    });

    it('unregisters quietly when the engine is gone', async () => {
      getDbServiceMock.mockResolvedValue(null);
      await new OpenBaoSecretsManager(client() as any).unregisterDatabase('svc-1');
    });

    it('returns null for database credentials when unavailable or failing', async () => {
      getDbServiceMock.mockResolvedValue(null);
      expect(
        await new OpenBaoSecretsManager(client() as any).getDatabaseCredential('svc-1', 'r')
      ).toBeNull();

      getDbServiceMock.mockResolvedValue({
        getCredentials: vi.fn().mockRejectedValue(new Error('x')),
      });
      expect(
        await new OpenBaoSecretsManager(client() as any).getDatabaseCredential('svc-1', 'r')
      ).toBeNull();

      getDbServiceMock.mockResolvedValue({
        getCredentials: vi.fn().mockResolvedValue({ username: 'u', password: 'p' }),
      });
      expect(
        await new OpenBaoSecretsManager(client() as any).getDatabaseCredential('svc-1', 'r')
      ).toEqual({
        username: 'u',
        password: 'p',
      });
    });
  });

  it('rotates the root token via the secret rotation service', async () => {
    const rotateOpenBaoRootToken = vi.fn().mockResolvedValue({ rotated: true });
    (getSecretRotationService as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      rotateOpenBaoRootToken,
    });
    const result = await new OpenBaoSecretsManager(client() as any).rotateToken();
    expect(rotateOpenBaoRootToken).toHaveBeenCalled();
    expect(result).toEqual({ rotated: true });
  });
});
