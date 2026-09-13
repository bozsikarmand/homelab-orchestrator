import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../secrets-manager.js', () => ({
  getSecretsManager: vi.fn(),
}));

vi.mock('../openbao-database.js', () => ({
  getOpenBaoDatabaseService: vi.fn(),
}));

vi.mock('./ssh.js', () => ({
  buildSshArgs: vi.fn().mockReturnValue(['-o', 'BatchMode=yes']),
  resolveProviderKeyPath: vi.fn().mockResolvedValue('/tmp/provider-key'),
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: {
    findFirst: vi.fn(),
  },
}));

import { getSecretsManager } from '../secrets-manager.js';
import { getOpenBaoDatabaseService } from '../openbao-database.js';
import { serviceRepository } from '../../repositories/service.js';
import {
  injectAgentCredentialsIntoTfVars,
  registerDynamicDatabase,
  installSecretsAgent,
} from './secrets.js';

const getSecretsManagerMock = getSecretsManager as unknown as ReturnType<typeof vi.fn>;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
} as any;

const service = { id: 'svc-1', catalogSlug: 'apex' } as any;

function definitionWith(vars: Array<{ name: string }>, templates?: any[]) {
  return { variables: vars, openbaoAgentTemplates: templates } as any;
}

function openbaoManager(overrides: Record<string, unknown> = {}) {
  return {
    backend: 'openbao',
    capabilities: { agentTemplates: true, databaseEngine: true },
    prepareAgentCredentials: vi.fn(),
    readServiceSecrets: vi.fn(),
    registerDatabase: vi.fn().mockResolvedValue(undefined),
    installAgent: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('injectAgentCredentialsIntoTfVars', () => {
  beforeEach(() => vi.clearAllMocks());

  it('does nothing when the secrets manager is missing', async () => {
    getSecretsManagerMock.mockResolvedValue(null);
    const tfvars: Record<string, unknown> = { ip_address: '10.0.0.5/24' };
    await injectAgentCredentialsIntoTfVars(service, definitionWith([], []), tfvars, logger);
    expect(tfvars).toEqual({ ip_address: '10.0.0.5/24' });
  });

  it('does nothing when the definition has no agent templates', async () => {
    getSecretsManagerMock.mockResolvedValue(openbaoManager());
    const tfvars: Record<string, unknown> = { ip_address: '10.0.0.5/24' };
    await injectAgentCredentialsIntoTfVars(service, definitionWith([], undefined), tfvars, logger);
    expect(tfvars).toEqual({ ip_address: '10.0.0.5/24' });
  });

  it('warns and skips when no VM IP tfvars exist', async () => {
    getSecretsManagerMock.mockResolvedValue(openbaoManager());
    const tfvars: Record<string, unknown> = {};
    await injectAgentCredentialsIntoTfVars(
      service,
      definitionWith([], [{ vmRole: 'app', name: 'n', field: 'f', destination: 'd' }]),
      tfvars,
      logger
    );
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('No ip_address'));
    expect(tfvars).toEqual({});
  });

  it('maps a single-VM ip_address onto the primary role and keeps legacy names', async () => {
    const mgr = openbaoManager();
    mgr.prepareAgentCredentials.mockResolvedValue({
      roleId: 'r1',
      secretId: 's1',
      openbaoAddr: 'https://bao:8200',
    });
    getSecretsManagerMock.mockResolvedValue(mgr);

    const tfvars: Record<string, unknown> = { ip_address: '10.0.0.5/24' };
    await injectAgentCredentialsIntoTfVars(
      service,
      definitionWith(
        [],
        [
          { vmRole: 'db', name: 'n', field: 'f', destination: 'd' },
          { vmRole: 'web', name: 'n', field: 'f', destination: 'd' },
        ]
      ),
      tfvars,
      logger
    );

    expect(mgr.prepareAgentCredentials).toHaveBeenCalledWith({
      serviceId: 'svc-1',
      vmRole: 'web', // app absent → web is primary
      vmIp: '10.0.0.5',
    });
    expect(tfvars['openbao_address']).toBe('https://bao:8200');
    expect(tfvars['openbao_role_id_web']).toBe('r1');
    expect(tfvars['openbao_secret_id_web']).toBe('s1');
    expect(tfvars['openbao_role_id']).toBe('r1'); // legacy alias
    expect(tfvars['openbao_secret_id']).toBe('s1');
  });

  it('creates per-role credentials for multi-VM services and tolerates per-role failure', async () => {
    const mgr = openbaoManager();
    mgr.prepareAgentCredentials
      .mockResolvedValueOnce({
        roleId: 'r-db',
        secretId: 's-db',
        openbaoAddr: 'https://bao:8200',
      })
      .mockRejectedValueOnce(new Error('approle quota'));
    getSecretsManagerMock.mockResolvedValue(mgr);

    const tfvars: Record<string, unknown> = {
      db_ip_address: '10.0.0.10/24',
      web_ip_address: '10.0.0.11/24',
    };
    await injectAgentCredentialsIntoTfVars(
      service,
      definitionWith(
        [],
        [
          { vmRole: 'db', name: 'n', field: 'f', destination: 'd' },
          { vmRole: 'web', name: 'n', field: 'f', destination: 'd' },
        ]
      ),
      tfvars,
      logger
    );

    expect(tfvars['openbao_role_id_db']).toBe('r-db');
    expect(tfvars['openbao_role_id_web']).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('web VM'));
    // address still set from the successful role
    expect(tfvars['openbao_address']).toBe('https://bao:8200');
  });

  it('injects Infisical machine identity credentials when the backend returns them', async () => {
    const mgr = openbaoManager();
    mgr.prepareAgentCredentials.mockResolvedValue({
      clientId: 'ci',
      clientSecret: 'cs',
      infisicalAddr: 'https://infisical:8080',
    });
    getSecretsManagerMock.mockResolvedValue(mgr);

    const tfvars: Record<string, unknown> = { ip_address: '10.0.0.5/24' };
    await injectAgentCredentialsIntoTfVars(
      service,
      definitionWith([], [{ vmRole: 'app', name: 'n', field: 'f', destination: 'd' }]),
      tfvars,
      logger
    );

    expect(tfvars['infisical_address']).toBe('https://infisical:8080');
    expect(tfvars['infisical_client_id_app']).toBe('ci');
    expect(tfvars['infisical_client_secret']).toBe('cs');
    expect(tfvars['openbao_address']).toBeUndefined();
  });
});

describe('registerDynamicDatabase', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns immediately for definitions without an Oracle SYS password variable', async () => {
    getSecretsManagerMock.mockResolvedValue(openbaoManager());
    await registerDynamicDatabase(
      service,
      definitionWith([{ name: 'domain' }]),
      {},
      { db_vm_ip: '10.0.0.10' },
      logger
    );
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('skips when the backend lacks the database engine capability', async () => {
    const mgr = openbaoManager({ capabilities: { agentTemplates: true, databaseEngine: false } });
    getSecretsManagerMock.mockResolvedValue(mgr);
    await registerDynamicDatabase(
      service,
      definitionWith([{ name: 'oracle_sys_password' }]),
      {},
      { db_vm_ip: '10.0.0.10' },
      logger
    );
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('does not support'));
    expect(mgr.registerDatabase).not.toHaveBeenCalled();
  });

  it('warns and skips when terraform outputs carry no DB IP', async () => {
    const mgr = openbaoManager();
    getSecretsManagerMock.mockResolvedValue(mgr);
    await registerDynamicDatabase(
      service,
      definitionWith([{ name: 'oracle_sys_password' }]),
      {},
      {},
      logger
    );
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('No DB IP'));
    expect(mgr.registerDatabase).not.toHaveBeenCalled();
  });

  it('warns and skips when no SYS password exists in the secrets backend', async () => {
    const mgr = openbaoManager();
    mgr.readServiceSecrets.mockResolvedValue({});
    getSecretsManagerMock.mockResolvedValue(mgr);
    await registerDynamicDatabase(
      service,
      definitionWith([{ name: 'oracle_sys_password' }]),
      {},
      { db_vm_ip: { value: '10.0.0.10/24' } },
      logger
    );
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('No SYS password'));
    expect(mgr.registerDatabase).not.toHaveBeenCalled();
  });

  it('registers the DB and rotates root credentials on OpenBao (19c → XEPDB1)', async () => {
    const mgr = openbaoManager();
    mgr.readServiceSecrets.mockResolvedValue({ oracle_sys_password: 'sys-secret' });
    getSecretsManagerMock.mockResolvedValue(mgr);
    const rotateRootCredentials = vi.fn().mockResolvedValue(undefined);
    (getOpenBaoDatabaseService as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      rotateRootCredentials,
    });

    await registerDynamicDatabase(
      service,
      definitionWith([{ name: 'oracle_sys_password' }]),
      { oracle_version: '19c' },
      { db_vm_ip: '10.0.0.10/24' },
      logger
    );

    expect(mgr.registerDatabase).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceId: 'svc-1',
        dbType: 'oracle',
        host: '10.0.0.10',
        port: 1521,
        serviceName: 'XEPDB1',
        adminUsername: 'SYS',
        adminPassword: 'sys-secret',
      })
    );
    expect(rotateRootCredentials).toHaveBeenCalledWith('svc-svc-1-oracle');
  });

  it('uses FREEPDB1 for non-19c versions and skips rotation off OpenBao', async () => {
    const mgr = openbaoManager({ backend: 'bitwarden' });
    mgr.readServiceSecrets.mockResolvedValue({ oracle_sys_password: 'sys-secret' });
    getSecretsManagerMock.mockResolvedValue(mgr);

    await registerDynamicDatabase(
      service,
      definitionWith([{ name: 'oracle_sys_password' }]),
      { oracle_version: '23ai' },
      { vm_ip: '10.0.0.10' },
      logger
    );

    expect(mgr.registerDatabase).toHaveBeenCalledWith(
      expect.objectContaining({ serviceName: 'FREEPDB1' })
    );
    expect(getOpenBaoDatabaseService).not.toHaveBeenCalled();
  });

  it('treats registration failure as non-critical', async () => {
    const mgr = openbaoManager();
    mgr.readServiceSecrets.mockResolvedValue({ oracle_sys_password: 'sys-secret' });
    mgr.registerDatabase.mockRejectedValue(new Error('engine unavailable'));
    getSecretsManagerMock.mockResolvedValue(mgr);

    await expect(
      registerDynamicDatabase(
        service,
        definitionWith([{ name: 'oracle_sys_password' }]),
        {},
        { db_vm_ip: '10.0.0.10' },
        logger
      )
    ).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('non-critical'));
  });
});

describe('installSecretsAgent', () => {
  beforeEach(() => vi.clearAllMocks());

  const provider = { credentials: { sshJumpHost: 'root@192.168.1.156' } } as any;

  it('skips when the backend has no agent template capability', async () => {
    const mgr = openbaoManager({ capabilities: { agentTemplates: false, databaseEngine: true } });
    getSecretsManagerMock.mockResolvedValue(mgr);
    await installSecretsAgent(service, {}, new Map(), provider, logger);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('does not support'));
    expect(mgr.installAgent).not.toHaveBeenCalled();
  });

  it('requires a running OpenBao service for the openbao backend', async () => {
    const mgr = openbaoManager();
    getSecretsManagerMock.mockResolvedValue(mgr);
    (serviceRepository.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    await installSecretsAgent(
      service,
      { db_vm_ip: '10.0.0.10' },
      new Map([['db', { privateKeyPath: '/tmp/db-key' } as any]]),
      provider,
      logger
    );

    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('No running OpenBao'));
    expect(mgr.installAgent).not.toHaveBeenCalled();
  });

  it('installs the agent per VM using the matching ephemeral key', async () => {
    const mgr = openbaoManager();
    getSecretsManagerMock.mockResolvedValue(mgr);
    (serviceRepository.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      outputs: { api_addr: 'https://192.168.100.101:8200' },
      ipAddress: null,
    });

    const keys = new Map([
      ['db', { privateKeyPath: '/tmp/db-key' } as any],
      ['web', { privateKeyPath: '/tmp/web-key' } as any],
    ]);
    const outputs = { db_vm_ip: '10.0.0.10/24', web_vm_ip: '10.0.0.11/24' };
    const definition = definitionWith(
      [],
      [
        {
          vmRole: 'db',
          name: 'db-creds',
          field: 'password',
          destination: '/etc/db.pass',
          perms: '600',
        },
      ]
    );

    await installSecretsAgent(service, outputs, keys, provider, logger, definition);

    expect(mgr.installAgent).toHaveBeenCalledTimes(2);
    expect(mgr.installAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceId: 'svc-1',
        vmRole: 'db',
        vmIp: '10.0.0.10',
        openbaoAddr: 'https://192.168.100.101:8200',
        templates: [
          expect.objectContaining({ name: 'db-creds', destination: '/etc/db.pass', perms: '600' }),
        ],
      })
    );
    expect(mgr.installAgent).toHaveBeenCalledWith(
      expect.objectContaining({ vmRole: 'web', vmIp: '10.0.0.11', templates: [] })
    );
  });

  it('falls back to the single-VM output when no prefixed keys match', async () => {
    const mgr = openbaoManager();
    getSecretsManagerMock.mockResolvedValue(mgr);
    (serviceRepository.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      outputs: {},
      ipAddress: '192.168.100.101',
    });

    const keys = new Map([['', { privateKeyPath: '/tmp/single-key' } as any]]);
    await installSecretsAgent(service, { vm_ip: '10.0.0.9' }, keys, provider, logger);

    expect(mgr.installAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        vmRole: 'app',
        vmIp: '10.0.0.9',
        openbaoAddr: 'https://192.168.100.101:8200',
      })
    );
  });

  it('continues with the next VM when one install fails', async () => {
    const mgr = openbaoManager();
    mgr.installAgent
      .mockRejectedValueOnce(new Error('ssh timeout'))
      .mockResolvedValueOnce(undefined);
    getSecretsManagerMock.mockResolvedValue(mgr);
    (serviceRepository.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      outputs: { api_addr: 'https://192.168.100.101:8200' },
      ipAddress: null,
    });

    const keys = new Map([
      ['db', { privateKeyPath: '/tmp/db-key' } as any],
      ['web', { privateKeyPath: '/tmp/web-key' } as any],
    ]);
    const outputs = { db_vm_ip: '10.0.0.10', web_vm_ip: '10.0.0.11' };

    await installSecretsAgent(service, outputs, keys, provider, logger);

    expect(mgr.installAgent).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('db VM'));
  });
});
