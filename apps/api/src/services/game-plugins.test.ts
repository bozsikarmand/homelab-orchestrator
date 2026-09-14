import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('./deploy/ssh.js', () => ({
  buildSshArgs: vi.fn(() => ['-i', '/key', '-o', 'StrictHostKeyChecking=no']),
}));

import { execFile } from 'child_process';
import {
  parsePluginChecksums,
  listInstalledPlugins,
  uninstallPlugin,
  uninstallAllPlugins,
  acceptBluemapDownloadIfPresent,
  waitForServerReady,
} from './game-plugins.js';

const execFileMock = execFile as unknown as ReturnType<typeof vi.fn>;

/** Make promisify(execFile) resolve/reject with the given result. */
function primeSsh(error: Error | null, stdout = '', stderr = '') {
  // The mock has no util.promisify.custom, so promisify(execFile) resolves
  // with the single success value — pass the {stdout, stderr} object through.
  execFileMock.mockImplementation(
    (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, v: unknown) => void) =>
      cb(error, { stdout, stderr })
  );
}

describe('parsePluginChecksums (F-P2-010)', () => {
  it('parses a comma-separated id=sha256 map', () => {
    const input =
      'bluemap=aabbccdd00112233aabbccdd00112233aabbccdd00112233aabbccdd00112233, essentialsx=0011223300112233001122330011223300112233001122330011223300112233';
    const map = parsePluginChecksums(input);
    expect(map.size).toBe(2);
    expect(map.get('bluemap')).toBe(
      'aabbccdd00112233aabbccdd00112233aabbccdd00112233aabbccdd00112233'
    );
    expect(map.get('essentialsx')).toBe(
      '0011223300112233001122330011223300112233001122330011223300112233'
    );
  });

  it('returns an empty map for missing/empty input', () => {
    expect(parsePluginChecksums(undefined).size).toBe(0);
    expect(parsePluginChecksums('').size).toBe(0);
  });

  it('skips malformed entries', () => {
    const map = parsePluginChecksums(
      'bluemap=bad, noequals, valid=0011223300112233001122330011223300112233001122330011223300112233'
    );
    expect(map.size).toBe(1);
    expect(map.has('bluemap')).toBe(false);
    expect(map.has('valid')).toBe(true);
  });
});

describe('SSH-backed plugin operations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const target = { ip: '10.0.0.5', jumpHost: 'jump.example.com' };

  it('lists plugins and mods sorted by filename', async () => {
    primeSsh(null, 'mod\tbar.jar\t99\nplugin\tfoo.jar\t1234\n\n');
    const plugins = await listInstalledPlugins(target);
    expect(plugins).toEqual([
      { filename: 'bar.jar', sizeBytes: 99, kind: 'mod' },
      { filename: 'foo.jar', sizeBytes: 1234, kind: 'plugin' },
    ]);
    // both plugins/ and mods/ are scanned in a single SSH call
    expect(execFileMock).toHaveBeenCalledTimes(1);
    const [, args] = execFileMock.mock.calls[0];
    expect(args[args.length - 2]).toBe('deploy@10.0.0.5');
    expect(args[args.length - 1]).toContain('/plugins');
    expect(args[args.length - 1]).toContain('/mods');
  });

  it('returns an empty list when nothing is installed', async () => {
    primeSsh(null, '');
    await expect(listInstalledPlugins(target)).resolves.toEqual([]);
  });

  it('rejects unsafe filenames on uninstall', async () => {
    await expect(uninstallPlugin(target, '../evil.jar')).rejects.toThrow(/Invalid plugin filename/);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('uninstalls a plugin from both dirs and restarts the server', async () => {
    primeSsh(null, '');
    await uninstallPlugin(target, 'blue-map.jar');
    const [, args] = execFileMock.mock.calls[0];
    const cmd = args[args.length - 1];
    expect(cmd).toContain('rm -f');
    expect(cmd).toContain('blue-map.jar');
    expect(cmd).toContain('systemctl --user restart game-server');
  });

  it('removes every jar and restarts on uninstallAllPlugins', async () => {
    primeSsh(null, '');
    await uninstallAllPlugins(target);
    const [, args] = execFileMock.mock.calls[0];
    const cmd = args[args.length - 1];
    expect(cmd).toContain('-delete');
    expect(cmd).toContain('systemctl --user restart game-server');
  });

  it('returns false quickly when Bluemap is not installed', async () => {
    primeSsh(null, 'no\n');
    await expect(acceptBluemapDownloadIfPresent(target, 0)).resolves.toBe(false);
  });

  it('returns false when the Bluemap probe SSH fails', async () => {
    primeSsh(new Error('conn refused'));
    await expect(acceptBluemapDownloadIfPresent(target, 0)).resolves.toBe(false);
  });

  it('times out waiting for the Bluemap core.conf', async () => {
    primeSsh(null, 'yes\n');
    await expect(acceptBluemapDownloadIfPresent(target, 0)).resolves.toBe(false);
  });

  it('detects server readiness from version_history.json', async () => {
    primeSsh(null, 'ready\n');
    await expect(waitForServerReady(target)).resolves.toBe(true);
  });

  it('reports not-ready when the probe window elapses', async () => {
    primeSsh(null, '');
    await expect(waitForServerReady(target, 0)).resolves.toBe(false);
  });
});
