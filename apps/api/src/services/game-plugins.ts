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

/**
 * Look up a Spigot resource via Spiget and return the metadata we need
 * to download it onto the VM.
 */
async function fetchSpigetMeta(id: string): Promise<{ filename: string; downloadUrl: string }> {
  const r = await fetch(`https://api.spiget.org/v2/resources/${encodeURIComponent(id)}?fields=id,name`);
  if (!r.ok) throw new Error(`Spiget lookup failed for ${id}: ${r.status}`);
  const data = (await r.json()) as { id: number; name: string };
  return {
    filename: `${safeName(data.name)}-spiget-${data.id}.jar`,
    // Spiget redirects to the real jar (including externally hosted ones like EssentialsX).
    downloadUrl: `https://api.spiget.org/v2/resources/${data.id}/download`,
  };
}

/**
 * Look up the latest version of a Modrinth project and return the primary
 * jar file URL plus its real filename.
 */
async function fetchModrinthMeta(slug: string): Promise<{ filename: string; downloadUrl: string }> {
  const r = await fetch(`https://api.modrinth.com/v2/project/${encodeURIComponent(slug)}/version`);
  if (!r.ok) throw new Error(`Modrinth lookup failed for ${slug}: ${r.status}`);
  const versions = (await r.json()) as Array<{
    version_number: string;
    files: Array<{ filename: string; url: string; primary: boolean }>;
  }>;
  if (!versions.length) throw new Error(`Modrinth project ${slug} has no versions`);
  // Take the most recent version (Modrinth returns newest first by default).
  const version = versions[0];
  const file = version.files.find((f) => f.primary) || version.files[0];
  if (!file) throw new Error(`Modrinth version for ${slug} has no files`);
  return { filename: file.filename, downloadUrl: file.url };
}

/**
 * Download a plugin/mod onto the VM and restart the game-server.
 */
export async function installPlugin(
  target: SshTarget,
  source: PluginSource,
  id: string,
): Promise<{ filename: string }> {
  const meta = source === 'modrinth' ? await fetchModrinthMeta(id) : await fetchSpigetMeta(id);

  // Final defence-in-depth — never let the metadata response sneak in a
  // filename that could escape the plugins dir.
  if (!SAFE_FILENAME_RE.test(meta.filename)) {
    throw new Error(`Refusing to install plugin with unsafe filename: ${meta.filename}`);
  }
  // Single-quote escape just in case (shouldn't be needed given the regex above).
  const safeFile = meta.filename.replace(/'/g, "'\\''");
  const safeUrl = meta.downloadUrl.replace(/'/g, "'\\''");

  // Download to a temp path first, validate it's actually a jar (ZIP magic
  // 'PK\x03\x04'), and only then move it into place. Some Spiget resources
  // (e.g. EssentialsX) are externally hosted and the /download endpoint
  // redirects to an HTML page rather than a jar — we'd otherwise leave a
  // broken file in plugins/ that crashes the server on next start.
  const tmpPath = `/tmp/plugin-dl-${Date.now()}.bin`;
  const finalPath = `${PLUGINS_DIR}/${safeFile}`;
  const cmd = [
    `sudo mkdir -p ${PLUGINS_DIR}`,
    `curl -fsSL --max-time 300 -o '${tmpPath}' '${safeUrl}'`,
    // The file must start with the ZIP magic bytes (PK\x03\x04) to be a
    // valid jar. Anything else (HTML, JSON, redirect page) is rejected.
    `head -c 4 '${tmpPath}' | od -An -tx1 | tr -d ' \\n' | grep -qx '504b0304' || ` +
      `(rm -f '${tmpPath}'; echo 'downloaded file is not a valid jar (probably an HTML redirect page — try the other source)' >&2; exit 1)`,
    `sudo mv '${tmpPath}' '${finalPath}'`,
    `sudo chown deploy:deploy '${finalPath}'`,
    `XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user restart game-server`,
  ].join(' && ');

  await sshCommand(target, cmd, 600000);
  return { filename: meta.filename };
}

/**
 * Remove an installed jar by filename and restart the server.
 */
export async function uninstallPlugin(target: SshTarget, filename: string): Promise<void> {
  if (!SAFE_FILENAME_RE.test(filename)) {
    throw new Error(`Invalid plugin filename: ${filename}`);
  }
  const safeFile = filename.replace(/'/g, "'\\''");
  const cmd = [
    `sudo rm -f '${PLUGINS_DIR}/${safeFile}'`,
    `XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user restart game-server`,
  ].join(' && ');
  await sshCommand(target, cmd, 120000);
}

/**
 * Remove ALL .jar files in the plugins directory and restart the server.
 * Server-managed dot-directories like .paper-remapped are left alone.
 */
export async function uninstallAllPlugins(target: SshTarget): Promise<void> {
  const cmd = [
    `sudo find ${PLUGINS_DIR} -maxdepth 1 -type f -name '*.jar' -delete`,
    `XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user restart game-server`,
  ].join(' && ');
  await sshCommand(target, cmd, 120000);
}
