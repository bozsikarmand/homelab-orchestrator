/**
 * Shared RCON helper for talking to a running game-server container.
 *
 * The game-server VM runs the itzg/minecraft-server image rootless under the
 * deploy user. The image bundles `rcon-cli` and configures it from env vars
 * at startup, so we can drop into the container and run RCON commands
 * without managing any credentials of our own:
 *
 *   ssh deploy@VM 'XDG_RUNTIME_DIR=/run/user/$(id -u) podman exec game-server rcon-cli ...'
 *
 * IMPORTANT: no sudo. The container is rootless, so root has no visibility
 * into deploy's podman storage and `sudo podman exec` would fail with
 * "no such container".
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import { buildSshArgs } from './deploy/ssh.js';
import type { SshTarget } from './game-plugins.js';

const execFileAsync = promisify(execFile);

const SSH_KEY_PATH = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';

// Minecraft player names: 3-16 chars from [A-Za-z0-9_]. Bedrock allows
// longer names so we go to 32. Anything outside this set could end up
// being shell-interpreted.
const SAFE_NAME_RE = /^[A-Za-z0-9_]{1,32}$/;

function sshCommand(target: SshTarget, cmd: string, timeout = 30000) {
  const args = buildSshArgs(SSH_KEY_PATH, target.jumpHost);
  return execFileAsync('ssh', [...args, `deploy@${target.ip}`, cmd], { timeout });
}

/**
 * Run an arbitrary rcon-cli command inside the game-server container.
 * Each argument is single-quoted so it can't be re-interpreted by the
 * remote shell, and stderr is captured into the rejected error so the
 * caller can show a useful message instead of an opaque 500.
 */
// Strip ANSI color escape sequences (\x1b[…m) from RCON output. EssentialsX
// on Paper colourises some replies (yellow/red/reset) and rcon-cli passes
// them through verbatim, which would make any name regex match fail.
function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

export async function rconCli(target: SshTarget, ...rconArgs: string[]): Promise<string> {
  const escaped = rconArgs.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ');
  const cmd = `XDG_RUNTIME_DIR=/run/user/$(id -u) podman exec game-server rcon-cli ${escaped} 2>&1`;
  try {
    const { stdout } = await sshCommand(target, cmd, 30000);
    return stripAnsi(stdout).trim();
  } catch (err: any) {
    const msg = stripAnsi((err.stdout || err.stderr || err.message || '').toString()).trim();
    throw new Error(`rcon-cli failed: ${msg.slice(0, 200) || 'no output'}`);
  }
}

/**
 * Return the list of currently online player names.
 *
 * The `list` reply format varies between server flavours:
 *
 *   Vanilla:  "There are 2/20 players online: Notch, jeb_"
 *   Paper:    "There are 1 out of maximum 10 players online.\n
 *              default: armandbozsik"
 *   Paper +   "There are 3 out of maximum 10 players online.\n
 *   groups     default: alice, bob\n
 *              admin: charlie"
 *
 * Strategy: walk every line, take the part after the FIRST colon on that
 * line as the comma-separated name list, and accept anything that passes
 * SAFE_NAME_RE. Header lines without a colon are skipped naturally.
 */
export async function getOnlinePlayers(target: SshTarget): Promise<string[]> {
  const out = await rconCli(target, 'list');
  const names: string[] = [];
  for (const line of out.split('\n')) {
    const colonAt = line.indexOf(':');
    if (colonAt < 0) continue;
    const namesPart = line.slice(colonAt + 1).trim();
    if (!namesPart) continue;
    for (const candidate of namesPart.split(',').map((n) => n.trim())) {
      if (SAFE_NAME_RE.test(candidate)) names.push(candidate);
    }
  }
  return names;
}

/**
 * Teleport a player to an EssentialsX warp by name. Goes through
 * `essentials:warp` so the configured teleport-delay, cancel-after-move,
 * and cooldown all still apply — exactly the same effect as the player
 * typing /warp <name> in chat.
 */
export async function teleportPlayerToWarp(
  target: SshTarget,
  player: string,
  warpName: string,
): Promise<string> {
  if (!SAFE_NAME_RE.test(player)) {
    throw new Error(`Invalid player name: ${player}`);
  }
  // Warp names follow the same character set as player names in
  // EssentialsX (it derives the file name from them).
  if (!SAFE_NAME_RE.test(warpName)) {
    throw new Error(`Invalid warp name: ${warpName}`);
  }
  return rconCli(target, 'essentials:warp', warpName, player);
}
