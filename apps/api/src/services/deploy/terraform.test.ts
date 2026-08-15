import { describe, it, expect } from 'vitest';
import { buildTfEnv, writeProviderConfig } from './terraform.js';
import type { Provider } from '../../generated/prisma/client.js';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

function makeProvider(type: string, credentials: Record<string, unknown>): Provider {
  return {
    id: 'test-id',
    orgId: 'test-org',
    type: type as any,
    name: 'Test Provider',
    credentials: credentials as any,
    status: 'PENDING' as any,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe('buildTfEnv (F-P2-001)', () => {
  describe('PROXMOX provider', () => {
    it('does not expose token or SSH private key in env', () => {
      const provider = makeProvider('PROXMOX', {
        endpoint: 'https://pve.example.com:8006',
        tokenId: 'root@pam!token',
        tokenSecret: 'abc123',
        sshUsername: 'root',
        sshPrivateKey: '-----BEGIN OPENSSH PRIVATE KEY-----',
        insecureTls: true,
      });

      const env = buildTfEnv(provider);
      expect(env.PROXMOX_VE_API_TOKEN).toBeUndefined();
      expect(env.PROXMOX_VE_SSH_PRIVATE_KEY).toBeUndefined();
      expect(env.PROXMOX_VE_SSH_USERNAME).toBeUndefined();
      expect(env.PROXMOX_VE_INSECURE).toBeUndefined();
    });
  });

  describe('HETZNER provider', () => {
    it('does not expose API token in env', () => {
      const provider = makeProvider('HETZNER', {
        apiToken: 'hetzner-api-token-123',
      });

      const env = buildTfEnv(provider);
      expect(env.HCLOUD_TOKEN).toBeUndefined();
    });
  });

  describe('AWS provider', () => {
    it('points to a shared credentials file instead of exposing keys in env', () => {
      const provider = makeProvider('AWS', {
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        region: 'eu-central-1',
      });

      const env = buildTfEnv(provider);
      expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
      expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(env.AWS_SHARED_CREDENTIALS_FILE).toBe('./.aws-credentials');
      expect(env.AWS_DEFAULT_REGION).toBe('eu-central-1');
    });

    it('returns empty env when AWS credentials are incomplete', () => {
      const provider = makeProvider('AWS', {
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      });

      const env = buildTfEnv(provider);
      expect(Object.keys(env)).toHaveLength(0);
    });
  });

  describe('unknown provider', () => {
    it('returns empty env for unknown provider type', () => {
      const provider = makeProvider('UNKNOWN', { token: 'test' });
      const env = buildTfEnv(provider);
      expect(Object.keys(env)).toHaveLength(0);
    });
  });
});

describe('writeProviderConfig (F-P2-001)', () => {
  it('writes Proxmox api_token into provider.tf instead of env', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tf-proxmox-'));
    const provider = makeProvider('PROXMOX', {
      endpoint: 'https://pve.example.com:8006',
      tokenId: 'root@pam!token',
      tokenSecret: 'abc123',
    });

    await writeProviderConfig(workspace, provider);
    const providerTf = await fs.readFile(path.join(workspace, 'provider.tf'), 'utf-8');
    expect(providerTf).toContain('api_token = "root@pam!token=abc123"');
    expect(providerTf).toContain('endpoint = "https://pve.example.com:8006"');

    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('writes Hetzner token into provider.tf', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tf-hetzner-'));
    const provider = makeProvider('HETZNER', { apiToken: 'hcloud-secret' });

    await writeProviderConfig(workspace, provider);
    const providerTf = await fs.readFile(path.join(workspace, 'provider.tf'), 'utf-8');
    expect(providerTf).toContain('token = "hcloud-secret"');

    await fs.rm(workspace, { recursive: true, force: true });
  });

  describe('insecure TLS flag (F-P2-005)', () => {
    const originalNodeEnv = process.env.NODE_ENV;

    afterEach(() => {
      process.env.NODE_ENV = originalNodeEnv;
    });

    it('omits insecure = true in production even when credentials request it', async () => {
      process.env.NODE_ENV = 'production';
      const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tf-proxmox-prod-'));
      const provider = makeProvider('PROXMOX', {
        endpoint: 'https://pve.example.com:8006',
        tokenId: 'root@pam!token',
        tokenSecret: 'abc123',
        insecureTls: true,
      });

      await writeProviderConfig(workspace, provider);
      const providerTf = await fs.readFile(path.join(workspace, 'provider.tf'), 'utf-8');
      expect(providerTf).not.toContain('insecure = true');

      await fs.rm(workspace, { recursive: true, force: true });
    });

    it('allows insecure = true in non-production environments', async () => {
      delete process.env.NODE_ENV;
      const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tf-proxmox-dev-'));
      const provider = makeProvider('PROXMOX', {
        endpoint: 'https://pve.example.com:8006',
        tokenId: 'root@pam!token',
        tokenSecret: 'abc123',
        insecureTls: true,
      });

      await writeProviderConfig(workspace, provider);
      const providerTf = await fs.readFile(path.join(workspace, 'provider.tf'), 'utf-8');
      expect(providerTf).toContain('insecure = true');

      await fs.rm(workspace, { recursive: true, force: true });
    });
  });

  it('writes AWS shared credentials file with restricted permissions', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'tf-aws-'));
    const provider = makeProvider('AWS', {
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    });

    await writeProviderConfig(workspace, provider);
    const credsPath = path.join(workspace, '.aws-credentials');
    const credsContent = await fs.readFile(credsPath, 'utf-8');
    expect(credsContent).toContain('AKIAIOSFODNN7EXAMPLE');
    expect(credsContent).toContain('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
    const stats = await fs.stat(credsPath);
    // eslint-disable-next-line no-bitwise
    expect(stats.mode & 0o777).toBe(0o600);

    await fs.rm(workspace, { recursive: true, force: true });
  });
});
