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

// Minecraft entity IDs that are safe to expose as a "bring to me" target.
// Restricted set to prevent someone using this to teleport hostile mobs or
// game-breaking entities (dragons, withers, item_frames, etc.).
const SAFE_ENTITY_TYPES = new Set([
  'minecraft:cow',
  'minecraft:pig',
  'minecraft:sheep',
  'minecraft:chicken',
  'minecraft:horse',
  'minecraft:donkey',
  'minecraft:mule',
  'minecraft:llama',
  'minecraft:wolf',
  'minecraft:cat',
  'minecraft:ocelot',
  'minecraft:fox',
  'minecraft:rabbit',
  'minecraft:goat',
  'minecraft:bee',
  'minecraft:villager',
  'minecraft:allay',
  'minecraft:axolotl',
  'minecraft:parrot',
  'minecraft:panda',
  'minecraft:turtle',
  'minecraft:frog',
  'minecraft:camel',
  'minecraft:mooshroom',
  'minecraft:strider',
  'minecraft:polar_bear',
  'minecraft:trader_llama',
  'minecraft:armadillo',
  'minecraft:sniffer',
]);

/**
 * Teleport all entities of a given type within `radius` blocks of a player
 * to that player. Uses Minecraft's `execute at <player> run tp @e[...]`
 * pattern so the entity search is relative to the player's current
 * position, not the console (which has no position).
 *
 * Entity type must be in the SAFE_ENTITY_TYPES whitelist — prevents
 * operators from using this to spawn or move dragons/withers/item_frames
 * by mistake, and prevents SQL-injection-style escapes into the command.
 *
 * Caps entity count at 50 to avoid accidentally moving a whole farm's
 * worth of cows at once.
 */
export async function bringEntitiesToPlayer(
  target: SshTarget,
  player: string,
  entityType: string,
  radius: number = 200,
  limit: number = 50,
  fromX?: number,
  fromZ?: number,
): Promise<string> {
  if (!SAFE_NAME_RE.test(player)) {
    throw new Error(`Invalid player name: ${player}`);
  }
  if (!SAFE_ENTITY_TYPES.has(entityType)) {
    throw new Error(`Entity type not allowed: ${entityType}`);
  }
  if (radius < 1 || radius > 1000) {
    throw new Error(`Radius must be between 1 and 1000, got ${radius}`);
  }
  if (limit < 1 || limit > 200) {
    throw new Error(`Limit must be between 1 and 200, got ${limit}`);
  }

  // Pre-flight check: verify at least one matching entity exists so the
  // caller gets a useful error instead of a silent no-op when the radius
  // is too small or the entity is in another dimension.
  const checkCmd = fromX !== undefined && fromZ !== undefined
    ? `execute as ${player} at @s positioned ${Math.round(fromX)} ~ ${Math.round(fromZ)} run data get entity @e[type=${entityType},distance=..${radius},limit=1] Pos`
    : `execute at ${player} run data get entity @e[type=${entityType},distance=..${radius},limit=1] Pos`;
  const checkResult = await rconCli(target, checkCmd);
  if (checkResult.includes('No entity was found')) {
    throw new Error(`No ${entityType} found within ${radius} blocks`);
  }

  let cmd: string;
  if (fromX !== undefined && fromZ !== undefined) {
    const xi = Math.round(fromX);
    const zi = Math.round(fromZ);
    // Search around the specified X,Z coordinates at the player's Y level
    cmd = `execute as ${player} at @s positioned ${xi} ~ ${zi} run tp @e[type=${entityType},distance=..${radius},limit=${limit}] @s`;
  } else {
    cmd = `execute at ${player} run tp @e[type=${entityType},distance=..${radius},limit=${limit}] ${player}`;
  }
  return rconCli(target, cmd);
}

/**
 * Teleport all leashed entities near a player to that player.
 * Best-effort: teleports up to `limit` leashed entities within `radius`
 * blocks of the player's current position.
 */
export async function bringLeashedEntitiesToPlayer(
  target: SshTarget,
  player: string,
  radius: number = 100,
  limit: number = 20,
): Promise<string> {
  if (!SAFE_NAME_RE.test(player)) {
    throw new Error(`Invalid player name: ${player}`);
  }
  if (radius < 1 || radius > 1000) {
    throw new Error(`Radius must be between 1 and 1000, got ${radius}`);
  }
  if (limit < 1 || limit > 200) {
    throw new Error(`Limit must be between 1 and 200, got ${limit}`);
  }
  const selector = `@e[distance=..${radius},nbt={Leash:{}},type=!player,limit=${limit}]`;
  const cmd = `execute as ${player} at @s run tp ${selector} @s`;
  return rconCli(target, cmd);
}

// Export for the frontend so the UI can render the same list
export const SAFE_ENTITY_TYPE_LIST = Array.from(SAFE_ENTITY_TYPES);

// Allowed dimensions + the max Y to search *under* when locating a safe
// surface block. The value must be below the dimension's build ceiling so
// spreadplayers' raytrace starts in open air:
//   - Overworld 1.18+: build height -64..320 → 319 is safe
//   - Nether: bedrock roof at Y=128 → 125 keeps us under it
//   - End: no ceiling → 255 is plenty
const DIMENSION_MAX_Y: Record<string, number> = {
  overworld: 319,
  the_nether: 125,
  the_end: 255,
};

// Minecraft world border clamp — vanilla default is ±29,999,984 but we
// round down to 30M for a simple sanity check.
const WORLD_BORDER = 30_000_000;

/**
 * Teleport a player to an (X, Z) coordinate on the map, letting
 * `spreadplayers ... under <maxY>` find the highest solid block so the
 * player always lands on the surface — never inside a wall or the void.
 *
 * Uses `execute in minecraft:<dimension>` so the teleport works regardless
 * of which dimension the player is currently standing in, and so Nether
 * coords get the right Y ceiling (bedrock roof at Y=128).
 *
 * The `spreadDistance=0 maxRange=1` pair pins the landing spot to within
 * ~1 block of the requested (X, Z) — spreadplayers insists on a nonzero
 * maxRange even for a single target.
 */
export async function teleportPlayerToCoords(
  target: SshTarget,
  player: string,
  x: number,
  z: number,
  dimension: string = 'overworld',
): Promise<string> {
  if (!SAFE_NAME_RE.test(player)) {
    throw new Error(`Invalid player name: ${player}`);
  }
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    throw new Error(`Coordinates must be finite numbers`);
  }
  if (Math.abs(x) > WORLD_BORDER || Math.abs(z) > WORLD_BORDER) {
    throw new Error(`Coordinates out of world bounds`);
  }
  const maxY = DIMENSION_MAX_Y[dimension];
  if (maxY === undefined) {
    throw new Error(`Unknown dimension: ${dimension}`);
  }
  const xi = Math.round(x);
  const zi = Math.round(z);
  // Pass as a single string — splitting would make rcon-cli's flag parser
  // interpret negative coordinates (e.g. -2554) as shorthand flags.
  const cmd = `execute in minecraft:${dimension} run spreadplayers ${xi} ${zi} 0 1 under ${maxY} false ${player}`;
  const result = await rconCli(target, cmd);
  // Best-effort: bring leashed pets to the new location after teleport
  try {
    await bringLeashedEntitiesToPlayer(target, player, 100, 20);
  } catch {
    // Ignore — leashed pets teleport is best-effort
  }
  return result;
}

export const SAFE_DIMENSIONS = Object.keys(DIMENSION_MAX_Y);
