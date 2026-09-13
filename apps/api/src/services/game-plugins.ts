/**
 * Game-server plugin/mod management.
 *
 * Lets users install Spigot plugins or Modrinth mods on a running game-server
 * VM after the initial deploy. Works by SSH'ing to the VM and curling the jar
 * directly into /opt/game-server/data/plugins, then restarting the systemd
 * user service so the new jar is picked up.
 *
 * The persistent orchestrator key (mounted at SSH_KEY_PATH) is injected as an
 * authorized_keys entry on every game-server VM during deploy via
 * getOrchestratorPublicKey() in deploy/terraform.ts, so we can reuse it here
 * without going through the ephemeral deploy key.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import { buildSshArgs } from './deploy/ssh.js';

const execFileAsync = promisify(execFile);

const SSH_KEY_PATH = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
const DATA_DIR = '/opt/game-server/data';
const PLUGINS_DIR = `${DATA_DIR}/plugins`;
const MODS_DIR = `${DATA_DIR}/mods`;

// Allow only safe characters in installed jar filenames so we never construct a
// path that could escape the plugins directory.
const SAFE_FILENAME_RE = /^[A-Za-z0-9._+\- ]+\.jar$/;

export type PluginSource = 'spiget' | 'modrinth';
export type PluginKind = 'plugin' | 'mod';

const SHA256_RE = /^[a-f0-9]{64}$/i;

/**
 * Parse a comma-separated checksum map from service config, e.g.
 *   "bluemap=abc123...,essentialsx=def456..."
 * Returns a Map from plugin ID/slug to lower-case SHA-256 hex.
 */
export function parsePluginChecksums(input: string | undefined | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!input || typeof input !== 'string') return map;
  for (const part of input.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const id = trimmed.slice(0, eq).trim().toLowerCase();
    const hash = trimmed
      .slice(eq + 1)
      .trim()
      .toLowerCase();
    if (id && SHA256_RE.test(hash)) {
      map.set(id, hash);
    }
  }
  return map;
}

export interface InstalledPlugin {
  filename: string;
  sizeBytes: number;
  kind: PluginKind;
}

export interface SshTarget {
  ip: string;
  jumpHost?: string;
}

function sshCommand(target: SshTarget, cmd: string, timeout = 120000) {
  const args = buildSshArgs(SSH_KEY_PATH, target.jumpHost);
  return execFileAsync('ssh', [...args, `deploy@${target.ip}`, cmd], { timeout });
}

/**
 * List jar files currently in the plugins/ AND mods/ directories.
 * Each entry is tagged with its kind so the uninstall path knows where to
 * find it. Uses sudo because /opt/game-server/data may be root-owned by
 * the rootful itzg image and unreadable to the deploy user otherwise.
 */
export async function listInstalledPlugins(target: SshTarget): Promise<InstalledPlugin[]> {
  const scan = (dir: string, kind: PluginKind) =>
    `if sudo test -d ${dir}; then sudo find ${dir} -maxdepth 1 -type f -name '*.jar' -printf '${kind}\\t%f\\t%s\\n'; fi`;
  const cmd = `${scan(PLUGINS_DIR, 'plugin')}; ${scan(MODS_DIR, 'mod')}`;
  const { stdout } = await sshCommand(target, cmd, 30000);
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line): InstalledPlugin => {
      const [kind, filename, size] = line.split('\t');
      return { filename, sizeBytes: Number(size) || 0, kind: kind as PluginKind };
    })
    .sort((a, b) => a.filename.localeCompare(b.filename));
}

/**
 * Sanitize a plugin name into a safe filename component.
 */
function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._+\-]/g, '_').slice(0, 80) || 'plugin';
}

interface PluginMeta {
  filename: string;
  downloadUrl: string;
  kind: PluginKind;
}

/**
 * Poll the VM until /opt/game-server/data/version_history.json exists, which
 * tells us the itzg image has finished pulling Paper and the server has
 * booted at least once. Returns true if the file appeared in time.
 */
export async function waitForServerReady(target: SshTarget, maxSeconds = 600): Promise<boolean> {
  const start = Date.now();
  while ((Date.now() - start) / 1000 < maxSeconds) {
    try {
      const { stdout } = await sshCommand(
        target,
        `sudo test -f ${DATA_DIR}/version_history.json && echo ready || true`,
        15000
      );
      if (stdout.trim() === 'ready') return true;
    } catch {
      // SSH may briefly fail during first boot — keep polling.
    }
    await new Promise((r) => setTimeout(r, 10000));
  }
  return false;
}

/**
 * Read /opt/game-server/data/version_history.json on the VM to learn which
 * Minecraft version the running server is on. Returns null if the file
 * doesn't exist yet (server hasn't booted) or can't be parsed.
 */
async function detectMcVersion(target: SshTarget): Promise<string | null> {
  try {
    const { stdout } = await sshCommand(
      target,
      `sudo cat ${DATA_DIR}/version_history.json 2>/dev/null || true`,
      15000
    );
    if (!stdout.trim()) return null;
    const data = JSON.parse(stdout) as { currentVersion?: string };
    if (!data.currentVersion) return null;
    // Paper writes "git-Paper-1.21.10 (MC: 1.21.10)" — extract just the MC part.
    const m = data.currentVersion.match(/MC:\s*([\d.]+)/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/**
 * Look up a Spigot resource via Spiget. Spiget plugins always go to plugins/.
 * Spiget's API doesn't reliably expose Minecraft version compat, so no
 * filtering is possible — caller has been warned.
 */
async function fetchSpigetMeta(id: string): Promise<PluginMeta> {
  const r = await fetch(
    `https://api.spiget.org/v2/resources/${encodeURIComponent(id)}?fields=id,name`
  );
  if (!r.ok) throw new Error(`Spiget lookup failed for ${id}: ${r.status}`);
  const data = (await r.json()) as { id: number; name: string };
  return {
    filename: `${safeName(data.name)}-spiget-${data.id}.jar`,
    // Spiget redirects to the real jar (including externally hosted ones like EssentialsX).
    downloadUrl: `https://api.spiget.org/v2/resources/${data.id}/download`,
    kind: 'plugin',
  };
}

/**
 * Look up a Modrinth project. Tries strict MC version compat first; if no
 * versions match (common right after a Mojang release — plugins lag behind
 * declared compat in their Modrinth metadata) falls back to the absolute
 * latest release and lets the user know. Routes to mods/ vs plugins/ based
 * on project_type.
 */
/**
 * Map a service `game_type` config value to the Modrinth loader name(s)
 * that should match. Falls back to undefined → no loader filter.
 */
function gameTypeToModrinthLoaders(gameType: string | undefined | null): string[] | undefined {
  // Default to Paper-family loaders when game_type is missing. Some older
  // service records were created before game_type was persisted into config,
  // and without a loader filter Modrinth's first match for a multi-platform
  // project (e.g. bluemap) is the Sponge jar — wrong for our Paper-based
  // game-server image.
  if (!gameType) return ['paper', 'spigot', 'bukkit'];
  const map: Record<string, string[]> = {
    'minecraft-paper': ['paper', 'spigot', 'bukkit'],
    'minecraft-purpur': ['purpur', 'paper', 'spigot', 'bukkit'],
    'minecraft-folia': ['folia', 'paper'],
    'minecraft-spigot': ['spigot', 'bukkit'],
    'minecraft-fabric': ['fabric'],
    'minecraft-forge': ['forge'],
    'minecraft-neoforge': ['neoforge'],
    'minecraft-quilt': ['quilt', 'fabric'],
  };
  return map[gameType];
}

async function fetchModrinthMeta(
  slug: string,
  mcVersion: string | null,
  loaders?: string[]
): Promise<PluginMeta> {
  // Project metadata gives us the loaders[] list, which is the reliable
  // signal for whether a project is a Bukkit/Paper plugin (loads from
  // plugins/) or a Fabric/Forge mod (loads from mods/). project_type
  // alone is unreliable — Modrinth marks many Bukkit plugins (including
  // EssentialsX) as project_type='mod' for legacy reasons.
  const projR = await fetch(`https://api.modrinth.com/v2/project/${encodeURIComponent(slug)}`);
  if (!projR.ok) throw new Error(`Modrinth lookup failed for ${slug}: ${projR.status}`);
  const project = (await projR.json()) as { project_type?: string; loaders?: string[] };
  const PLUGIN_LOADERS = new Set([
    'bukkit',
    'spigot',
    'paper',
    'purpur',
    'folia',
    'waterfall',
    'velocity',
    'bungeecord',
  ]);
  const projectLoaders = project.loaders || [];
  // If ANY loader is a Bukkit/Paper-family loader, treat it as a plugin
  // (jar lands in plugins/). Otherwise it's a mod (mods/).
  const kind: PluginKind = projectLoaders.some((l) => PLUGIN_LOADERS.has(l)) ? 'plugin' : 'mod';

  type ModrinthVersion = {
    version_number: string;
    game_versions: string[];
    files: Array<{ filename: string; url: string; primary: boolean }>;
  };

  // Modrinth's `loaders` query is AND semantics — a version must support
  // EVERY listed loader to match. Most projects only declare one or two
  // loaders (e.g. Bluemap is just "paper" + "purpur" + "folia"), so passing
  // ["paper","spigot","bukkit"] to be lenient actually returns nothing.
  // Iterate the preferred loader list and use the first one that finds
  // matching versions.
  const baseUrl = `https://api.modrinth.com/v2/project/${encodeURIComponent(slug)}/version`;
  const mcQs = mcVersion ? `game_versions=${encodeURIComponent(JSON.stringify([mcVersion]))}` : '';
  const loaderList = loaders && loaders.length ? loaders : [];

  const tryFetch = async (qs: string): Promise<ModrinthVersion[]> => {
    const r = await fetch(qs ? `${baseUrl}?${qs}` : baseUrl);
    if (!r.ok) return [];
    return (await r.json()) as ModrinthVersion[];
  };

  let versions: ModrinthVersion[] = [];

  // 1) Strict — try each preferred loader in turn alongside the MC version.
  for (const loader of loaderList) {
    const loaderQs = `loaders=${encodeURIComponent(JSON.stringify([loader]))}`;
    const qs = mcQs ? `${loaderQs}&${mcQs}` : loaderQs;
    versions = await tryFetch(qs);
    if (versions.length) break;
  }

  // 2) Loosen — same loader chain but drop the MC version constraint.
  if (!versions.length) {
    for (const loader of loaderList) {
      const loaderQs = `loaders=${encodeURIComponent(JSON.stringify([loader]))}`;
      versions = await tryFetch(loaderQs);
      if (versions.length) break;
    }
  }

  // 3) Last resort — no filters at all. Required for projects that publish
  //    one universal jar without per-loader version metadata.
  if (!versions.length) {
    versions = await tryFetch('');
    if (!versions.length) {
      throw new Error(`Modrinth project '${slug}' has no versions at all`);
    }
  }

  const version = versions[0];
  const file = version.files.find((f) => f.primary) || version.files[0];
  if (!file) throw new Error(`Modrinth version for '${slug}' has no files`);
  return { filename: file.filename, downloadUrl: file.url, kind };
}

/**
 * Download a plugin/mod onto the VM and restart the game-server.
 */
export async function installPlugin(
  target: SshTarget,
  source: PluginSource,
  id: string,
  options?: { gameType?: string; sha256?: string }
): Promise<{ filename: string; kind: PluginKind; mcVersion: string | null }> {
  // F-P2-010: if a checksum is supplied, validate its format up front.
  const expectedSha256 = options?.sha256?.toLowerCase();
  if (expectedSha256 && !SHA256_RE.test(expectedSha256)) {
    throw new Error('Invalid plugin SHA-256 checksum format');
  }

  // Detect the running MC version up front so the Modrinth lookup can pick a
  // compatible release. Spiget doesn't expose version compat reliably so we
  // skip the check for that source — caller has been warned in the UI.
  const mcVersion = await detectMcVersion(target);
  const loaders = gameTypeToModrinthLoaders(options?.gameType);

  const meta: PluginMeta =
    source === 'modrinth'
      ? await fetchModrinthMeta(id, mcVersion, loaders)
      : await fetchSpigetMeta(id);

  // Final defence-in-depth — never let the metadata response sneak in a
  // filename that could escape the plugins dir.
  if (!SAFE_FILENAME_RE.test(meta.filename)) {
    throw new Error(`Refusing to install plugin with unsafe filename: ${meta.filename}`);
  }
  // Single-quote escape just in case (shouldn't be needed given the regex above).
  const safeFile = meta.filename.replace(/'/g, "'\\''");
  const safeUrl = meta.downloadUrl.replace(/'/g, "'\\''");

  // Mods go in mods/, plugins go in plugins/. The itzg image's first-boot
  // env vars do this routing automatically; we have to do it ourselves on
  // post-deploy installs.
  const targetDir = meta.kind === 'mod' ? MODS_DIR : PLUGINS_DIR;
  const tmpPath = `/tmp/plugin-dl-${Date.now()}.bin`;
  const finalPath = `${targetDir}/${safeFile}`;
  // CRITICAL: copy ownership and SELinux context from the data dir parent
  // onto every new file/dir we touch. The rootless itzg container runs as
  // a subuid (100999 on the host) and uses a `:z` bind mount which tries
  // to relabel the entire tree on start; if our root-owned files have the
  // wrong SELinux label the relabel fails with EPERM and the container
  // exits 126 before it ever boots Paper.
  const checksumVerify = expectedSha256
    ? `echo '${expectedSha256}  ${tmpPath}' | sha256sum -c - || ` +
      `(rm -f '${tmpPath}'; echo 'SHA256 checksum mismatch — plugin download may have been tampered with' >&2; exit 1)`
    : '';
  const cmd = [
    `sudo mkdir -p ${targetDir}`,
    `sudo chown --reference=${DATA_DIR} ${targetDir}`,
    `command -v chcon >/dev/null && sudo chcon --reference=${DATA_DIR} ${targetDir} 2>/dev/null || true`,
    `curl -fsSL --max-time 300 -o '${tmpPath}' '${safeUrl}'`,
    // The file must start with the ZIP magic bytes (PK\x03\x04) to be a
    // valid jar. Anything else (HTML, JSON, redirect page) is rejected.
    `head -c 4 '${tmpPath}' | od -An -tx1 | tr -d ' \\n' | grep -qx '504b0304' || ` +
      `(rm -f '${tmpPath}'; echo 'downloaded file is not a valid jar (probably an HTML redirect page — try the other source)' >&2; exit 1)`,
    checksumVerify,
    `sudo mv '${tmpPath}' '${finalPath}'`,
    `sudo chown --reference=${DATA_DIR} '${finalPath}'`,
    `command -v chcon >/dev/null && sudo chcon --reference=${DATA_DIR} '${finalPath}' 2>/dev/null || true`,
    `XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user restart game-server`,
  ]
    .filter(Boolean)
    .join(' && ');

  await sshCommand(target, cmd, 600000);
  return { filename: meta.filename, kind: meta.kind, mcVersion };
}

/**
 * Remove an installed jar by filename and restart the server. Searches both
 * plugins/ and mods/ since the caller may not know which directory the jar
 * lives in.
 */
export async function uninstallPlugin(target: SshTarget, filename: string): Promise<void> {
  if (!SAFE_FILENAME_RE.test(filename)) {
    throw new Error(`Invalid plugin filename: ${filename}`);
  }
  const safeFile = filename.replace(/'/g, "'\\''");
  const cmd = [
    `sudo rm -f '${PLUGINS_DIR}/${safeFile}' '${MODS_DIR}/${safeFile}'`,
    `XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user restart game-server`,
  ].join(' && ');
  await sshCommand(target, cmd, 120000);
}

/**
 * If Bluemap was just installed it will fail to start with the message
 *
 *   [BlueMap] You must accept the required file download in order for
 *   BlueMap to work! Please check: /data/plugins/BlueMap/core.conf
 *
 * because Mojang's EULA requires explicit opt-in for the client jar download
 * Bluemap uses to extract block textures. The plugin still writes its default
 * `core.conf` on first run; we patch `accept-download: false` → `true` once
 * the file exists and bounce the server so Bluemap re-reads it and proceeds.
 *
 * Returns true if the patch was applied (or was already true), false if
 * Bluemap doesn't appear to be installed or the config file never showed up.
 */
export async function acceptBluemapDownloadIfPresent(
  target: SshTarget,
  maxSeconds = 120
): Promise<boolean> {
  const bluemapDir = `${PLUGINS_DIR}/BlueMap`;
  const coreConf = `${bluemapDir}/core.conf`;
  // Bail out fast if the user didn't install Bluemap.
  try {
    const { stdout } = await sshCommand(
      target,
      `sudo test -d ${bluemapDir} && echo yes || echo no`,
      15000
    );
    if (stdout.trim() !== 'yes') return false;
  } catch {
    return false;
  }
  // Wait for Bluemap to write its default core.conf — happens during the
  // first failed startup right after we restarted the server.
  const start = Date.now();
  let exists = false;
  while ((Date.now() - start) / 1000 < maxSeconds) {
    try {
      const { stdout } = await sshCommand(
        target,
        `sudo test -f ${coreConf} && echo yes || echo no`,
        15000
      );
      if (stdout.trim() === 'yes') {
        exists = true;
        break;
      }
    } catch {
      // SSH may briefly fail during a restart cycle — keep polling.
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  if (!exists) return false;
  // Patch + restart in a single round-trip. The sed is idempotent so re-runs
  // on an already-patched config are no-ops.
  const cmd = [
    `sudo sed -i 's/^accept-download:.*/accept-download: true/' ${coreConf}`,
    `XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user restart game-server`,
  ].join(' && ');
  await sshCommand(target, cmd, 60000);
  return true;
}

/**
 * Remove every .jar in both plugins/ and mods/, then restart the server.
 * Server-managed dot-directories like .paper-remapped are left alone.
 */
export async function uninstallAllPlugins(target: SshTarget): Promise<void> {
  const cmd = [
    `for d in ${PLUGINS_DIR} ${MODS_DIR}; do sudo test -d "$d" && sudo find "$d" -maxdepth 1 -type f -name '*.jar' -delete; done; true`,
    `XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user restart game-server`,
  ].join(' && ');
  await sshCommand(target, cmd, 120000);
}
