import { describe, it, expect, vi, beforeEach } from 'vitest';

const execFileMock = vi.hoisted(() =>
  vi.fn((_cmd: string, _args: string[], cb: (e: Error | null, r?: unknown) => void) =>
    cb(null, { stdout: '', stderr: '' })
  )
);

vi.mock('child_process', () => ({ execFile: execFileMock }));

vi.mock('fs/promises', () => ({
  rm: vi.fn().mockResolvedValue(undefined),
  chmod: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn(),
}));

import { execFile } from 'child_process';
import { rm, chmod, readFile } from 'fs/promises';
import {
  generateEphemeralKeyPair,
  generateEphemeralKeyPairs,
  cleanupEphemeralKeyPair,
} from './ssh-keygen.js';

const rmMock = rm as unknown as ReturnType<typeof vi.fn>;
const readFileMock = readFile as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  readFileMock.mockResolvedValue('ssh-ed25519 AAAA test\n');
});

describe('generateEphemeralKeyPair', () => {
  it('removes leftovers, generates an ed25519 key and locks it to 0600', async () => {
    const result = await generateEphemeralKeyPair('/ws/svc-1');

    expect(rmMock).toHaveBeenCalledWith('/ws/svc-1/.deploy-key', { force: true });
    expect(rmMock).toHaveBeenCalledWith('/ws/svc-1/.deploy-key.pub', { force: true });
    const [cmd, args] = (execFile as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(cmd).toBe('ssh-keygen');
    expect(args).toEqual([
      '-t',
      'ed25519',
      '-f',
      '/ws/svc-1/.deploy-key',
      '-N',
      '',
      '-C',
      'deploy@homelab-orchestrator',
      '-q',
    ]);
    expect(chmod).toHaveBeenCalledWith('/ws/svc-1/.deploy-key', 0o600);
    expect(result).toEqual({
      privateKeyPath: '/ws/svc-1/.deploy-key',
      publicKey: 'ssh-ed25519 AAAA test',
    });
  });
});

describe('generateEphemeralKeyPairs', () => {
  it('generates one prefixed key per VM role', async () => {
    const keys = await generateEphemeralKeyPairs('/ws/svc-1', ['db', 'web']);

    expect(keys.size).toBe(2);
    expect(keys.get('db')?.privateKeyPath).toBe('/ws/svc-1/.deploy-key-db');
    expect(keys.get('web')?.privateKeyPath).toBe('/ws/svc-1/.deploy-key-web');

    const calls = (execFile as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][1]).toContain('deploy-db@homelab-orchestrator');
    expect(calls[1][1]).toContain('deploy-web@homelab-orchestrator');
  });

  it('returns an empty map for no prefixes', async () => {
    expect(await generateEphemeralKeyPairs('/ws', [])).toEqual(new Map());
    expect(execFileMock).not.toHaveBeenCalled();
  });
});

describe('cleanupEphemeralKeyPair', () => {
  it('removes the private key and its public counterpart', async () => {
    await cleanupEphemeralKeyPair('/tmp/k0');
    expect(rmMock).toHaveBeenCalledWith('/tmp/k0', { force: true });
    expect(rmMock).toHaveBeenCalledWith('/tmp/k0.pub', { force: true });
  });
});
