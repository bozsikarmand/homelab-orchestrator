import { describe, it, expect } from 'vitest';
import { buildSshArgs, PROVIDER_KEY_PATH, KNOWN_HOSTS_PATH } from './ssh.js';

describe('buildSshArgs', () => {
  it('returns basic args without jump host', () => {
    const args = buildSshArgs('key.pem');

    expect(args).toContain('-o');
    expect(args).toContain('StrictHostKeyChecking=accept-new');
    expect(args).toContain('BatchMode=yes');
    expect(args).toContain('-i');
    expect(args).toContain('key.pem');
    // No ProxyCommand when no jump host
    expect(args.join(' ')).not.toContain('ProxyCommand');
  });

  it('includes ProxyCommand with jump host', () => {
    const args = buildSshArgs('key.pem', 'root@bastion');

    expect(args).toContain('StrictHostKeyChecking=accept-new');
    expect(args).toContain('BatchMode=yes');

    const proxyArg = args.find((a) => a.startsWith('ProxyCommand='));
    expect(proxyArg).toBeDefined();
    expect(proxyArg).toContain(`-i ${PROVIDER_KEY_PATH}`);
    expect(proxyArg).toContain('root@bastion');
    expect(proxyArg).toContain('-W %h:%p');
  });

  it('uses custom provider key in ProxyCommand', () => {
    const args = buildSshArgs('key.pem', 'root@bastion', '/custom/key');

    const proxyArg = args.find((a) => a.startsWith('ProxyCommand='));
    expect(proxyArg).toBeDefined();
    expect(proxyArg).toContain('-i /custom/key');
    // Should NOT contain the default provider key path
    expect(proxyArg).not.toContain(PROVIDER_KEY_PATH);
  });

  it('always includes StrictHostKeyChecking=accept-new and BatchMode=yes', () => {
    for (const args of [
      buildSshArgs('key.pem'),
      buildSshArgs('key.pem', 'root@bastion'),
      buildSshArgs('key.pem', 'root@bastion', '/custom/key'),
    ]) {
      expect(args).toContain('StrictHostKeyChecking=accept-new');
      expect(args).toContain('BatchMode=yes');
    }
  });

  it('uses a persistent known_hosts file instead of /dev/null', () => {
    const args = buildSshArgs('key.pem', 'root@bastion');

    expect(args).toContain(`UserKnownHostsFile=${KNOWN_HOSTS_PATH}`);
    expect(args.join(' ')).not.toContain('UserKnownHostsFile=/dev/null');

    const proxyArg = args.find((a) => a.startsWith('ProxyCommand='));
    expect(proxyArg).toContain(`UserKnownHostsFile=${KNOWN_HOSTS_PATH}`);
    expect(proxyArg).not.toContain('UserKnownHostsFile=/dev/null');
  });
});
