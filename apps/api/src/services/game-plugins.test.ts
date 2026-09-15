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
  installPlugin,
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

describe('installPlugin', () => {
  const target = { ip: '10.0.0.5' };
  const fetchMock = vi.fn();

  function primeSshDispatch(versionHistory: string | null) {
    execFileMock.mockImplementation(
      (cmd: string, args: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) => {
        if (cmd !== 'ssh') return cb(new Error(`unexpected ${cmd}`));
        const remote = args[args.length - 1];
        if (remote.includes('version_history')) {
          cb(null, { stdout: versionHistory ?? '', stderr: '' });
        } else {
          cb(null, { stdout: '', stderr: '' });
        }
      }
    );
  }

  function jsonResponse(status: number, body: unknown): any {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects malformed checksums before touching the network', async () => {
    await expect(installPlugin(target, 'spiget', '1', { sha256: 'not-hex!' })).rejects.toThrow(
      /Invalid plugin SHA-256/
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it('installs a Spiget plugin into plugins/ and restarts the server', async () => {
    primeSshDispatch(JSON.stringify({ currentVersion: 'git-Paper-1.21.10 (MC: 1.21.10)' }));
    fetchMock.mockResolvedValue(jsonResponse(200, { id: 42, name: 'EssentialsX' }));

    const result = await installPlugin(target, 'spiget', '42', {
      sha256: 'A'.repeat(64),
    });

    expect(result).toEqual({
      filename: 'EssentialsX-spiget-42.jar',
      kind: 'plugin',
      mcVersion: '1.21.10',
    });
    const [, args] = execFileMock.mock.calls.at(-1)!;
    const cmd = args[args.length - 1];
    expect(cmd).toContain('curl -fsSL');
    expect(cmd).toContain('api.spiget.org/v2/resources/42/download');
    expect(cmd).toContain('/opt/game-server/data/plugins/EssentialsX-spiget-42.jar');
    expect(cmd).toContain('sha256sum -c');
    expect(cmd).toContain('systemctl --user restart game-server');
  });

  it('surfaces Spiget lookup failures', async () => {
    primeSshDispatch(null);
    fetchMock.mockResolvedValue(jsonResponse(404, {}));
    await expect(installPlugin(target, 'spiget', '99')).rejects.toThrow(
      /Spiget lookup failed for 99: 404/
    );
  });

  it('routes Modrinth Fabric projects to mods/ and picks the primary file', async () => {
    primeSshDispatch(null);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { project_type: 'mod', loaders: ['fabric'] }))
      .mockResolvedValueOnce(
        jsonResponse(200, [
          {
            version_number: '2.0',
            game_versions: ['1.21'],
            files: [
              { filename: 'mod-a.jar', url: 'https://cdn/mod-a.jar', primary: false },
              { filename: 'mod-b.jar', url: 'https://cdn/mod-b.jar', primary: true },
            ],
          },
        ])
      );

    const result = await installPlugin(target, 'modrinth', 'sodium', {
      gameType: 'minecraft-fabric',
    });

    expect(result.kind).toBe('mod');
    expect(result.filename).toBe('mod-b.jar');
    const [, args] = execFileMock.mock.calls.at(-1)!;
    expect(args[args.length - 1]).toContain('/mods/mod-b.jar');
  });

  it('falls back through the loader chain to the unfiltered list', async () => {
    primeSshDispatch(null);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { loaders: ['paper'] }))
      // strict loader+mc: empty -> loosened loader-only: empty -> unfiltered: hit
      .mockResolvedValueOnce(jsonResponse(200, []))
      .mockResolvedValueOnce(
        jsonResponse(200, [
          {
            version_number: '1.0',
            files: [{ filename: 'universal.jar', url: 'https://x/u.jar', primary: true }],
          },
        ])
      );

    const result = await installPlugin(target, 'modrinth', 'bluemap');

    expect(result.filename).toBe('universal.jar');
    expect(result.kind).toBe('plugin'); // paper loader -> plugin
  });

  it('throws when a Modrinth project has no versions at all', async () => {
    primeSshDispatch(null);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { loaders: ['paper'] }))
      .mockResolvedValueOnce(jsonResponse(200, []))
      .mockResolvedValueOnce(jsonResponse(200, []))
      .mockResolvedValueOnce(jsonResponse(200, []));

    await expect(installPlugin(target, 'modrinth', 'empty')).rejects.toThrow(
      /has no versions at all/
    );
  });
});
