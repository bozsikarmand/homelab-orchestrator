import { describe, it, expect } from 'vitest';
import { buildTfEnv } from './terraform.js';
import type { Provider } from '../../generated/prisma/client.js';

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

describe('buildTfEnv', () => {
  describe('PROXMOX provider', () => {
    it('builds env with tokenId and tokenSecret', () => {
      const provider = makeProvider('PROXMOX', {
        endpoint: 'https://pve.example.com:8006',
        tokenId: 'root@pam!token',
        tokenSecret: 'abc123',
      });

      const env = buildTfEnv(provider);
      expect(env.PROXMOX_VE_ENDPOINT).toBe('https://pve.example.com:8006');
      expect(env.PROXMOX_VE_API_TOKEN).toBe('root@pam!token=abc123');
      expect(env.PROXMOX_VE_SSH_AGENT).toBe('false');
    });

    it('builds env with apiToken (combined format)', () => {
      const provider = makeProvider('PROXMOX', {
        endpoint: 'https://pve.local:8006',
        apiToken: 'root@pam!token=secret',
      });

      const env = buildTfEnv(provider);
      expect(env.PROXMOX_VE_API_TOKEN).toBe('root@pam!token=secret');
    });

    it('includes SSH credentials when provided', () => {
      const provider = makeProvider('PROXMOX', {
        endpoint: 'https://pve.local:8006',
        apiToken: 'root@pam!token=secret',
        sshUsername: 'root',
        sshPrivateKey: '-----BEGIN OPENSSH PRIVATE KEY-----',
      });

      const env = buildTfEnv(provider);
      expect(env.PROXMOX_VE_SSH_USERNAME).toBe('root');
      expect(env.PROXMOX_VE_SSH_PRIVATE_KEY).toBe('-----BEGIN OPENSSH PRIVATE KEY-----');
    });

    it('sets insecure flag when configured', () => {
      const provider = makeProvider('PROXMOX', {
        endpoint: 'https://pve.local:8006',
        apiToken: 'test',
        insecureTls: true,
      });

      const env = buildTfEnv(provider);
      expect(env.PROXMOX_VE_INSECURE).toBe('1');
    });

    it('does not set insecure flag when not configured', () => {
      const provider = makeProvider('PROXMOX', {
        endpoint: 'https://pve.local:8006',
        apiToken: 'test',
      });

      const env = buildTfEnv(provider);
      expect(env.PROXMOX_VE_INSECURE).toBeUndefined();
    });

    it('handles provider without any token', () => {
      const provider = makeProvider('PROXMOX', {
        endpoint: 'https://pve.local:8006',
      });

      const env = buildTfEnv(provider);
      expect(env.PROXMOX_VE_ENDPOINT).toBe('https://pve.local:8006');
      expect(env.PROXMOX_VE_API_TOKEN).toBeUndefined();
    });
  });

  describe('HETZNER provider', () => {
    it('builds env with API token', () => {
      const provider = makeProvider('HETZNER', {
        apiToken: 'hetzner-api-token-123',
      });

      const env = buildTfEnv(provider);
      expect(env.HCLOUD_TOKEN).toBe('hetzner-api-token-123');
    });

    it('returns empty env when no token provided', () => {
      const provider = makeProvider('HETZNER', {});
      const env = buildTfEnv(provider);
      expect(Object.keys(env)).toHaveLength(0);
    });
  });

  describe('AWS provider', () => {
    it('builds env with all credentials', () => {
      const provider = makeProvider('AWS', {
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        region: 'eu-central-1',
      });

      const env = buildTfEnv(provider);
      expect(env.AWS_ACCESS_KEY_ID).toBe('AKIAIOSFODNN7EXAMPLE');
      expect(env.AWS_SECRET_ACCESS_KEY).toBe('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
      expect(env.AWS_DEFAULT_REGION).toBe('eu-central-1');
    });

    it('builds partial env when only some credentials provided', () => {
      const provider = makeProvider('AWS', {
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      });

      const env = buildTfEnv(provider);
      expect(env.AWS_ACCESS_KEY_ID).toBe('AKIAIOSFODNN7EXAMPLE');
      expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(env.AWS_DEFAULT_REGION).toBeUndefined();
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
