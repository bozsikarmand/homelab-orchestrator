import { vi, describe, it, expect, beforeEach } from 'vitest';

const fsMock = vi.hoisted(() => ({
  access: vi.fn(),
  writeFile: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn(),
}));

vi.mock('fs/promises', () => ({
  ...fsMock,
  default: fsMock,
  readFile: fsMock.readFile,
}));

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('../catalog.js', () => ({
  SERVICES_DIR: '/packages/services',
}));

vi.mock('./utils.js', () => ({
  inferGateway: vi.fn((ip: string) => ip.split('.').slice(0, 3).concat('1').join('.')),
}));

vi.mock('../config.js', () => ({
  getConfigService: () => ({ getConfig: async () => null }),
}));

import { execFile } from 'child_process';
import {
  writeProviderConfig,
  cleanupProviderCredentials,
  buildTfEnv,
  buildTfVars,
} from './terraform.js';

const execFileMock = execFile as unknown as ReturnType<typeof vi.fn>;

function primeExecFile(stdout = '', error: Error | null = null) {
  // promisify(execFile) appends the callback directly after the args when
  // no options object is given — accept both call shapes.
  execFileMock.mockImplementation(
    (_c: string, _a: string[], oOrCb: unknown, maybeCb?: (e: Error | null, v: unknown) => void) => {
      const cb = (typeof oOrCb === 'function' ? oOrCb : maybeCb) as (
        e: Error | null,
        v: unknown
      ) => void;
      cb(error, { stdout, stderr: '' });
    }
  );
}

const proxmoxProvider: any = {
  type: 'PROXMOX',
  credentials: {
    endpoint: 'https://pve.example.com:8006',
    tokenId: 'root@pam!terraform',
    tokenSecret: 'secret',
    node: 'pve-node',
    insecureTls: true,
  },
};

function definition(overrides: Record<string, unknown> = {}) {
  return {
    variables: [],
    terraform: {},
    ...overrides,
  } as any;
}

describe('deploy/terraform', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Defaults warm the cached orchestrator public key (ssh-keygen -y) for
    // every buildTfVars call in this file.
    fsMock.access.mockResolvedValue(undefined);
    primeExecFile('ssh-ed25519 AAAA orchestrator\n');
  });

  describe('writeProviderConfig', () => {
    it('writes a proxmox provider.tf with token pair and ssh block', async () => {
      fsMock.access.mockResolvedValue(undefined); // mounted key exists
      await writeProviderConfig('/ws', proxmoxProvider);

      const [filePath, content] = fsMock.writeFile.mock.calls[0];
      expect(filePath).toBe('/ws/provider.tf');
      expect(content).toContain('bpg/proxmox');
      expect(content).toContain('endpoint = "https://pve.example.com:8006"');
      expect(content).toContain('api_token = "root@pam!terraform=secret"');
      expect(content).toContain('username    = "root"');
      expect(content).toContain('"pve-node"');
      // insecure only outside production — NODE_ENV is "test" here
      expect(content).toContain('insecure = true');
      // no key material written when the mounted key exists
      expect(fsMock.writeFile.mock.calls.some((c) => String(c[0]).includes('ssh-key'))).toBe(false);
    });

    it('writes the private key into the workspace when not mounted', async () => {
      fsMock.access.mockRejectedValue(new Error('ENOENT'));
      await writeProviderConfig('/ws', {
        ...proxmoxProvider,
        credentials: { ...proxmoxProvider.credentials, sshPrivateKey: 'PRIVATE KEY' },
      });

      const keyWrite = fsMock.writeFile.mock.calls.find((c) => String(c[0]).includes('ssh-key'));
      expect(keyWrite).toBeDefined();
      expect(keyWrite[1]).toBe('PRIVATE KEY\n');
      expect(keyWrite[2]).toEqual({ mode: 0o600 });
    });

    it('writes a hetzner provider.tf with the token', async () => {
      await writeProviderConfig('/ws', {
        type: 'HETZNER',
        credentials: { apiToken: 'hcloud-tok' },
      });
      const [, content] = fsMock.writeFile.mock.calls[0];
      expect(content).toContain('hetznercloud/hcloud');
      expect(content).toContain('token = "hcloud-tok"');
    });

    it('writes AWS credentials with 0600 perms and the provider block', async () => {
      await writeProviderConfig('/ws', {
        type: 'AWS',
        credentials: { accessKeyId: 'AKIA', secretAccessKey: 'SAK' },
      });
      const credsWrite = fsMock.writeFile.mock.calls.find((c) => String(c[0]).includes('aws'));
      expect(credsWrite[1]).toContain('aws_access_key_id = AKIA');
      expect(credsWrite[2]).toEqual({ mode: 0o600 });
      expect(fsMock.writeFile).toHaveBeenCalledWith(
        '/ws/provider.tf',
        expect.stringContaining('hashicorp/aws')
      );
    });

    it('cleanupProviderCredentials removes all credential files', async () => {
      await cleanupProviderCredentials('/ws');
      const paths = fsMock.rm.mock.calls.map((c) => String(c[0]));
      expect(paths).toEqual(
        expect.arrayContaining([
          expect.stringContaining('provider.tf'),
          expect.stringContaining('.aws-credentials'),
          expect.stringContaining('.proxmox-ssh-key'),
        ])
      );
      expect(fsMock.rm.mock.calls.every((c) => c[1].force)).toBe(true);
    });
  });

  describe('buildTfEnv', () => {
    it('never exports secrets — only file paths and non-sensitive config', () => {
      expect(buildTfEnv({ type: 'PROXMOX', credentials: { region: 'eu' } } as any)).toEqual({
        PROXMOX_VE_ZONE: 'eu',
      });
      expect(buildTfEnv({ type: 'HETZNER', credentials: { apiToken: 'x' } } as any)).toEqual({});
      expect(
        buildTfEnv({
          type: 'AWS',
          credentials: { accessKeyId: 'a', secretAccessKey: 'b', region: 'eu-central-1' },
        } as any)
      ).toEqual({
        AWS_SHARED_CREDENTIALS_FILE: './.aws-credentials',
        AWS_DEFAULT_REGION: 'eu-central-1',
      });
    });
  });

  describe('buildTfVars', () => {
    it('generates passwords honoring showWhen and maps variables explicitly', async () => {
      const def = definition({
        variables: [
          { name: 'db_password', type: 'password', generate: true, generateLength: 32 },
          {
            name: 'api_key',
            type: 'password',
            generate: true,
            showWhen: { field: 'tier', value: ['pro'] },
          },
        ],
        terraform: { variableMapping: { db_password: 'db_pass_var', api_key: 'api_key' } },
      });

      const vars = await buildTfVars(
        def,
        { tier: 'free' },
        proxmoxProvider,
        new Map(),
        {},
        undefined,
        'svc-1'
      );
      expect(vars['service_id']).toBe('svc-1');
      expect(String(vars['db_pass_var'])).toMatch(/^[\w-]{32}$/);
      // showWhen mismatch -> not generated
      expect(vars['api_key']).toBeUndefined();

      const proVars = await buildTfVars(def, { tier: 'pro' }, proxmoxProvider, new Map());
      // mapped password vars do reach terraform under their mapped name
      expect(String(proVars['api_key'])).toHaveLength(24);
      const freeVars = await buildTfVars(def, { tier: 'free' }, proxmoxProvider, new Map());
      expect(freeVars['api_key']).toBeUndefined();
    });

    it('skips unmapped password fields and internal keys on direct passthrough', async () => {
      const def = definition({ variables: [{ name: 'secret_key', type: 'password' }] });
      const vars = await buildTfVars(
        def,
        { secret_key: 'user-secret', vm_id: 100, hostname: 'svc' },
        proxmoxProvider,
        new Map()
      );
      expect(vars['secret_key']).toBeUndefined();
      expect(vars['vm_id']).toBe(100); // internal key used for infra vars
    });

    it('appends the org subnet and infers the gateway', async () => {
      const vars = await buildTfVars(
        definition(),
        { ip_address: '10.0.0.5', vm_id: 100 },
        proxmoxProvider,
        new Map(),
        { subnetMask: '/24', domain: 'example.com' }
      );
      expect(vars['ip_address']).toBe('10.0.0.5/24');
      expect(vars['gateway']).toBe('10.0.0.1');
      expect(vars['domain']).toBe('example.com');
    });

    it('single-VM mode reuses the IP for db and web', async () => {
      const vars = await buildTfVars(
        definition(),
        { deployment_mode: 'single', ip_address: '10.0.0.9', vm_id: 105 },
        proxmoxProvider,
        new Map(),
        { subnetMask: '/24' }
      );
      expect(vars['deployment_mode']).toBe('single');
      expect(vars['db_ip_address']).toBe('10.0.0.9/24');
      expect(vars['web_ip_address']).toBe('10.0.0.9/24');
      expect(vars['db_vm_id']).toBe(105);
    });

    it('multi-VM services get the gateway from their sample IP', async () => {
      const def = definition({
        variables: [{ name: 'db_ip_address' }, { name: 'web_ip_address' }],
      });
      const vars = await buildTfVars(
        def,
        { db_ip_address: '10.0.1.10', web_ip_address: '10.0.1.11' },
        proxmoxProvider,
        new Map(),
        { subnetMask: '/24' }
      );
      expect(vars['gateway']).toBe('10.0.1.1');
      expect(vars['db_ip_address']).toBe('10.0.1.10/24');
    });

    it('passes compose yaml and environment payloads for generic services', async () => {
      fsMock.readFile.mockResolvedValue('services:\n  app:\n    image: x\n');
      const def = definition({ variables: [{ name: 'app_port' }] });
      const vars = await buildTfVars(
        def,
        { app_port: 8080 },
        proxmoxProvider,
        new Map(),
        {},
        'generic-web'
      );
      expect(vars['service_name']).toBe('generic-web');
      expect(String(vars['compose_yaml_base64'])).toBe(
        Buffer.from('services:\n  app:\n    image: x\n').toString('base64')
      );
      expect(String(vars['environment_base64'])).toBe(
        Buffer.from('app_port=8080\n').toString('base64')
      );
    });

    it('injects ephemeral keys merged with provider, orchestrator and user keys', async () => {
      fsMock.access.mockResolvedValue(undefined);
      primeExecFile('ssh-ed25519 AAAA orchestrator\n');
      const ephemeral = new Map([
        ['', { publicKey: 'ssh-ed25519 EPH', privateKeyPath: '/keys/eph' } as any],
      ]);
      const vars = await buildTfVars(
        definition(),
        { ssh_public_key: 'ssh-ed25519 USER' },
        { type: 'HETZNER', credentials: { sshPublicKey: 'ssh-ed25519 PROV' } } as any,
        ephemeral
      );
      const keys = vars['ssh_public_keys'] as string[];
      expect(keys[0]).toBe('ssh-ed25519 EPH');
      expect(keys).toContain('ssh-ed25519 PROV');
      expect(keys).toContain('ssh-ed25519 USER');
      expect(keys.some((k) => k.includes('orchestrator-backup'))).toBe(true);
      expect(vars['ssh_private_key_path']).toBe('/keys/eph');
    });

    it('per-VM ephemeral keys get their own variables', async () => {
      const ephemeral = new Map([
        ['db', { publicKey: 'ssh-db', privateKeyPath: '/keys/db' } as any],
        ['web', { publicKey: 'ssh-web', privateKeyPath: '/keys/web' } as any],
      ]);
      const vars = await buildTfVars(definition(), {}, proxmoxProvider, ephemeral);
      // the warm orchestrator backup key is appended to every VM
      expect(vars['db_ssh_public_keys']).toEqual([
        'ssh-db',
        'ssh-ed25519 AAAA orchestrator orchestrator-backup',
      ]);
      expect(vars['db_ssh_private_key_path']).toBe('/keys/db');
      expect(vars['web_ssh_public_keys']).toEqual([
        'ssh-web',
        'ssh-ed25519 AAAA orchestrator orchestrator-backup',
      ]);
    });
  });
});
