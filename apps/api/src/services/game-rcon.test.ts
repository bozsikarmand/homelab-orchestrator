import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('./deploy/ssh.js', () => ({
  buildSshArgs: vi.fn(() => ['-i', '/key']),
}));

import { execFile } from 'child_process';
import {
  rconCli,
  getOnlinePlayers,
  teleportPlayerToWarp,
  bringEntitiesToPlayer,
  teleportPlayerToCoords,
} from './game-rcon.js';

const execFileMock = execFile as unknown as ReturnType<typeof vi.fn>;

function primeSsh(error: Error | null, stdout = '', stderr = '') {
  // No util.promisify.custom on the mock: promisify resolves/rejects with
  // the single callback value, so pass {stdout, stderr} through.
  if (error) {
    (error as any).stdout = stdout;
    (error as any).stderr = stderr;
    execFileMock.mockImplementation(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) =>
        cb(error)
    );
  } else {
    execFileMock.mockImplementation(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v: unknown) => void) =>
        cb(null, { stdout, stderr })
    );
  }
}

describe('game RCON helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const target = { ip: '10.0.0.5' };

  describe('rconCli', () => {
    it('runs rcon-cli inside the rootless container and strips ANSI codes', async () => {
      primeSsh(null, '\x1b[33mhello\x1b[0m\n');
      await expect(rconCli(target, 'list')).resolves.toBe('hello');
      const [, args] = execFileMock.mock.calls[0];
      const cmd = args[args.length - 1];
      expect(cmd).toContain('podman exec game-server rcon-cli');
      expect(cmd).toContain("'list'");
      expect(cmd).not.toContain('sudo');
    });

    it('single-quotes arguments so the remote shell cannot re-interpret them', async () => {
      primeSsh(null, 'ok');
      await rconCli(target, 'essentials:warp', "it's");
      const [, args] = execFileMock.mock.calls[0];
      expect(args[args.length - 1]).toContain("'it'\\''s'");
    });

    it('surfaces stderr into the thrown error', async () => {
      primeSsh(new Error('exit 1'), '', 'Connection refused');
      await expect(rconCli(target, 'list')).rejects.toThrow('rcon-cli failed: Connection refused');
    });

    it('falls back to a generic message when there is no output', async () => {
      primeSsh(new Error(''));
      await expect(rconCli(target, 'list')).rejects.toThrow('rcon-cli failed: no output');
    });
  });

  describe('getOnlinePlayers', () => {
    it('parses the vanilla reply', async () => {
      primeSsh(null, 'There are 2/20 players online: Notch, jeb_');
      await expect(getOnlinePlayers(target)).resolves.toEqual(['Notch', 'jeb_']);
    });

    it('parses Paper replies with per-group lines and skips the header', async () => {
      primeSsh(
        null,
        'There are 3 out of maximum 10 players online.\ndefault: alice, bob\nadmin: charlie'
      );
      await expect(getOnlinePlayers(target)).resolves.toEqual(['alice', 'bob', 'charlie']);
    });

    it('returns an empty list when the server is empty', async () => {
      primeSsh(null, 'There are 0 out of maximum 20 players online.');
      await expect(getOnlinePlayers(target)).resolves.toEqual([]);
    });

    it('filters names that do not match the safe-name pattern', async () => {
      primeSsh(null, 'default: alice, ; rm -rf, bob');
      await expect(getOnlinePlayers(target)).resolves.toEqual(['alice', 'bob']);
    });
  });

  describe('teleportPlayerToWarp', () => {
    it('rejects unsafe player and warp names before touching SSH', async () => {
      await expect(teleportPlayerToWarp(target, 'bad;name', 'home')).rejects.toThrow(
        /Invalid player name/
      );
      await expect(teleportPlayerToWarp(target, 'Notch', 'bad warp')).rejects.toThrow(
        /Invalid warp name/
      );
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it('goes through essentials:warp so teleport rules apply', async () => {
      primeSsh(null, 'Teleporting');
      await teleportPlayerToWarp(target, 'Notch', 'home');
      const [, args] = execFileMock.mock.calls[0];
      expect(args[args.length - 1]).toContain("rcon-cli 'essentials:warp' 'home' 'Notch'");
    });
  });

  describe('bringEntitiesToPlayer', () => {
    it('validates player, entity type, radius and limit', async () => {
      await expect(bringEntitiesToPlayer(target, 'bad;name', 'minecraft:cow')).rejects.toThrow(
        /Invalid player name/
      );
      await expect(bringEntitiesToPlayer(target, 'Notch', 'minecraft:wither')).rejects.toThrow(
        /Entity type not allowed/
      );
      await expect(bringEntitiesToPlayer(target, 'Notch', 'minecraft:cow', 0)).rejects.toThrow(
        /Radius must be between/
      );
      await expect(
        bringEntitiesToPlayer(target, 'Notch', 'minecraft:cow', 100, 500)
      ).rejects.toThrow(/Limit must be between/);
    });

    it('is disabled server-side even for valid input', async () => {
      await expect(
        bringEntitiesToPlayer(target, 'Notch', 'minecraft:cow', 100, 50)
      ).rejects.toThrow(/temporarily disabled/);
    });
  });

  describe('teleportPlayerToCoords', () => {
    it('rejects unsafe input before touching SSH', async () => {
      await expect(teleportPlayerToCoords(target, 'bad;name', 0, 0)).rejects.toThrow(
        /Invalid player name/
      );
      await expect(teleportPlayerToCoords(target, 'Notch', NaN, 0)).rejects.toThrow(
        /finite numbers/
      );
      await expect(teleportPlayerToCoords(target, 'Notch', 40_000_000, 0)).rejects.toThrow(
        /world bounds/
      );
      await expect(teleportPlayerToCoords(target, 'Notch', 0, 0, 'moon')).rejects.toThrow(
        /Unknown dimension/
      );
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it('spreadplayers on the surface with the overworld ceiling', async () => {
      primeSsh(null, 'spread ok');
      await teleportPlayerToCoords(target, 'Notch', 100.6, -200.2);
      const [, args] = execFileMock.mock.calls[0];
      expect(args[args.length - 1]).toContain(
        'execute in minecraft:overworld run spreadplayers 101 -200 0 1 under 319 false Notch'
      );
    });

    it('uses the nether ceiling under the bedrock roof', async () => {
      primeSsh(null, 'spread ok');
      await teleportPlayerToCoords(target, 'Notch', 0, 0, 'the_nether');
      const [, args] = execFileMock.mock.calls[0];
      expect(args[args.length - 1]).toContain('under 125');
    });

    it('best-effort brings leashed entities after the teleport', async () => {
      primeSsh(null, 'spread ok');
      await teleportPlayerToCoords(target, 'Notch', 5, 5);
      // second rcon call: the leashed-entities teleport
      expect(execFileMock).toHaveBeenCalledTimes(2);
      const [, leashArgs] = execFileMock.mock.calls[1];
      expect(leashArgs[leashArgs.length - 1]).toContain('nbt={Leash:{}}');
    });
  });
});
