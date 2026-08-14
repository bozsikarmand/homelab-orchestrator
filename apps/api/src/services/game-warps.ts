/**
 * EssentialsX warps reader.
 *
 * EssentialsX persists each warp as a separate yaml file under
 * /opt/game-server/data/plugins/Essentials/warps/<name>.yml. Files look like:
 *
 *   name: spawn
 *   world: world
 *   x: 0.5
 *   y: 64.0
 *   z: 0.5
 *   yaw: 0.0
 *   pitch: 0.0
 *   world-name: world
 *
 * The orchestrator reads them via SSH using the persistent key already
 * trusted by every game-server VM.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import { parse as parseYaml } from 'yaml';
import { buildSshArgs } from './deploy/ssh.js';
import type { SshTarget } from './game-plugins.js';

const execFileAsync = promisify(execFile);

const SSH_KEY_PATH = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
const WARPS_DIR = '/opt/game-server/data/plugins/Essentials/warps';

export interface Warp {
  name: string;
  world: string;
  x: number;
  y: number;
  z: number;
  yaw?: number;
  pitch?: number;
}

function sshCommand(target: SshTarget, cmd: string, timeout = 30000) {
  const args = buildSshArgs(SSH_KEY_PATH, target.jumpHost);
  return execFileAsync('ssh', [...args, `deploy@${target.ip}`, cmd], { timeout });
}

/**
 * Read all warp yaml files in one SSH round-trip. Returns an empty list if
 * EssentialsX isn't installed yet (the warps dir doesn't exist).
 */
export async function listWarps(target: SshTarget): Promise<Warp[]> {
  // Stream every yaml in the warps dir with a header line so we can split
  // them client-side. Using sudo because /opt/game-server/data is owned by
  // the rootless container subuid and unreadable to deploy directly.
  const cmd =
    `if sudo test -d ${WARPS_DIR}; then ` +
    `for f in $(sudo find ${WARPS_DIR} -maxdepth 1 -type f -name '*.yml'); do ` +
    `echo "===WARP===$(basename $f .yml)"; sudo cat "$f"; done; ` +
    `fi`;
  const { stdout } = await sshCommand(target, cmd, 30000);

  const warps: Warp[] = [];
  const blocks = stdout.split(/^===WARP===/m).slice(1);
  for (const block of blocks) {
    const newlineAt = block.indexOf('\n');
    if (newlineAt < 0) continue;
    const filename = block.slice(0, newlineAt).trim();
    const yamlBody = block.slice(newlineAt + 1);
    try {
      const data = parseYaml(yamlBody) as Record<string, unknown>;
      // EssentialsX uses both 'world' and 'world-name' keys depending on
      // version — prefer 'world-name' if present (newer format).
      const world =
        (typeof data['world-name'] === 'string' && data['world-name']) ||
        (typeof data.world === 'string' && data.world) ||
        'world';
      warps.push({
        name: typeof data.name === 'string' ? data.name : filename,
        world,
        x: Number(data.x) || 0,
        y: Number(data.y) || 0,
        z: Number(data.z) || 0,
        yaw: data.yaw != null ? Number(data.yaw) : undefined,
        pitch: data.pitch != null ? Number(data.pitch) : undefined,
      });
    } catch {
      // Skip malformed warp file silently — it just won't show up.
    }
  }

  return warps.sort((a, b) => a.name.localeCompare(b.name));
}

// In-memory cache of warps per service. The bluemap webapp polls
// markers.json roughly once a second from every connected client, and we
// inject warp markers into that response — so without caching every poll
// would trigger an SSH call to read the warps dir. 30s freshness is fine
// because warps only change when a player runs /setwarp in-game.
const WARP_CACHE_TTL_MS = 30_000;
const warpCache = new Map<string, { warps: Warp[]; fetchedAt: number }>();

export async function getCachedWarps(serviceId: string, target: SshTarget): Promise<Warp[]> {
  const cached = warpCache.get(serviceId);
  if (cached && Date.now() - cached.fetchedAt < WARP_CACHE_TTL_MS) {
    return cached.warps;
  }
  try {
    const warps = await listWarps(target);
    warpCache.set(serviceId, { warps, fetchedAt: Date.now() });
    return warps;
  } catch {
    // SSH failure — return last known good if we have one, otherwise empty.
    return cached?.warps || [];
  }
}

/**
 * Detect whether Bluemap is installed (so the frontend can show or hide
 * the embedded map preview). Bluemap drops a `BlueMap-*.jar` into plugins/
 * and creates a config dir under plugins/BlueMap.
 */
export async function detectBluemap(target: SshTarget): Promise<boolean> {
  try {
    const { stdout } = await sshCommand(
      target,
      `sudo test -d /opt/game-server/data/plugins/BlueMap && echo yes || echo no`,
      15000
    );
    return stdout.trim() === 'yes';
  } catch {
    return false;
  }
}
