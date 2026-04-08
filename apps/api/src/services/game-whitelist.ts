/**
 * Minecraft whitelist management.
 *
 * The whitelist is stored on the game-server VM as
 * /opt/game-server/data/whitelist.json with the standard Mojang format:
 *
 *   [{ "uuid": "069a79f4-...", "name": "Notch" }, ...]
 *
 * Reads go through SSH directly against the file. Writes go through
 * `rcon-cli` inside the running game-server container so the change is
 * picked up immediately without a server restart and the UUID lookup
 * (which Mojang's API does for online-mode servers) is handled by the
 * server itself. The itzg image bundles rcon-cli and configures it from
 * env vars at startup so we don't need any credentials of our own.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import { buildSshArgs } from './deploy/ssh.js';
import type { SshTarget } from './game-plugins.js';

const execFileAsync = promisify(execFile);

const SSH_KEY_PATH = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
const DATA_DIR = '/opt/game-server/data';

// Allow only standard Minecraft player name characters. Mojang allows
// 3-16 chars from [A-Za-z0-9_]. We're permissive on length to leave room
// for Bedrock player names which can be longer, but still reject anything
// that could end up being shell-interpreted.
const SAFE_NAME_RE = /^[A-Za-z0-9_]{1,32}$/;

export interface WhitelistEntry {
  uuid: string;
  name: string;
}

function sshCommand(target: SshTarget, cmd: string, timeout = 30000) {
  const args = buildSshArgs(SSH_KEY_PATH, target.jumpHost);
  return execFileAsync('ssh', [...args, `deploy@${target.ip}`, cmd], { timeout });
}

/**
 * Run a command inside the game-server podman container.
 *
 * IMPORTANT: no sudo here — the container runs rootless under the deploy
 * user, so root has no visibility into its podman storage. Calling
 * `sudo podman exec game-server …` fails with "no such container" because
 * root's podman state is empty. We're already SSH'd in as deploy, so just
 * run podman directly with XDG_RUNTIME_DIR pointing at deploy's user
 * runtime so podman finds the rootless socket.
 */
async function rconCli(target: SshTarget, ...rconArgs: string[]): Promise<string> {
  // Each arg is single-quoted to prevent shell interpretation, and any
  // single quotes inside the arg are escaped via the standard '\'' dance.
  const escaped = rconArgs.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ');
  const cmd = `XDG_RUNTIME_DIR=/run/user/$(id -u) podman exec game-server rcon-cli ${escaped} 2>&1`;
  try {
    const { stdout } = await sshCommand(target, cmd, 30000);
    return stdout.trim();
  } catch (err: any) {
    // execFileAsync rejects with the full output attached on err.stdout/stderr
    // — surface the actual rcon-cli message so the user sees something useful
    // instead of an opaque 500.
    const msg = (err.stdout || err.stderr || err.message || '').toString().trim();
    throw new Error(`rcon-cli failed: ${msg.slice(0, 200) || 'no output'}`);
  }
}

/**
 * Read the current whitelist.json from the VM. Returns an empty array if the
 * file doesn't exist yet (no players have ever been added).
 */
export async function listWhitelist(target: SshTarget): Promise<WhitelistEntry[]> {
  try {
    const { stdout } = await sshCommand(
      target,
      `sudo cat ${DATA_DIR}/whitelist.json 2>/dev/null || echo '[]'`,
      15000,
    );
    const trimmed = stdout.trim() || '[]';
    const data = JSON.parse(trimmed);
    if (!Array.isArray(data)) return [];
    return data
      .filter((e: any) => e && typeof e.name === 'string')
      .map((e: any) => ({ uuid: String(e.uuid || ''), name: String(e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/**
 * Whether the whitelist is currently enforced. Reads `white-list=` out of
 * server.properties — RCON has no read-side query for this so the file is
 * the source of truth.
 */
export async function getWhitelistEnabled(target: SshTarget): Promise<boolean> {
  try {
    const { stdout } = await sshCommand(
      target,
      `sudo grep -E '^white-list=' ${DATA_DIR}/server.properties 2>/dev/null || true`,
      15000,
    );
    return stdout.trim().endsWith('=true');
  } catch {
    return false;
  }
}

/**
 * Toggle whitelist enforcement. RCON's `whitelist on|off` flips the
 * server.properties value AND applies it immediately, so no restart.
 */
export async function setWhitelistEnabled(target: SshTarget, enabled: boolean): Promise<void> {
  await rconCli(target, 'whitelist', enabled ? 'on' : 'off');
}

/**
 * Add a player by name. RCON resolves the UUID against Mojang for
 * online-mode servers, so the name has to be a real account; offline
 * servers accept any name. Throws if the player can't be resolved.
 */
export async function addWhitelist(target: SshTarget, name: string): Promise<string> {
  if (!SAFE_NAME_RE.test(name)) {
    throw new Error(`Invalid player name: ${name}`);
  }
  const out = await rconCli(target, 'whitelist', 'add', name);
  // RCON returns "Added <name> to the whitelist" on success or
  // "Player is already whitelisted" / "That player does not exist" otherwise.
  if (/does not exist/i.test(out)) {
    throw new Error(`Player "${name}" does not exist (Mojang lookup failed). Check the spelling.`);
  }
  return out;
}

/**
 * Remove a player by name. Idempotent — RCON returns a friendly message
 * even if the name wasn't on the list.
 */
export async function removeWhitelist(target: SshTarget, name: string): Promise<string> {
  if (!SAFE_NAME_RE.test(name)) {
    throw new Error(`Invalid player name: ${name}`);
  }
  return rconCli(target, 'whitelist', 'remove', name);
}
