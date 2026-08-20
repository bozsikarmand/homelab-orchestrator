/**
 * Git integration for APEX application export/import.
 *
 * Exports APEX applications from the DB VM via SQLcl, stores them in a
 * per-service git repository cache, and optionally pushes to a remote repo.
 * Imports applications from the git repo back into APEX.
 */

import { serviceRepository } from '../../repositories/service.js';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getSecretsManager } from '../secrets-manager.js';
import { resolveApexTargets, runOnDb, scpToDb, uploadRuntimeScript } from './common.js';

const execFileAsync = promisify(execFile);

const GIT_CACHE_ROOT = process.env.APEX_GIT_CACHE || '/data/apex-git';

/**
 * Parse APEX application directory names (`f<appId>`) into numeric app IDs.
 */
export function parseAppDirNames(names: string[]): number[] {
  return names.filter((name) => /^f\d+$/.test(name)).map((name) => parseInt(name.slice(1), 10));
}

/**
 * Build the GIT_SSH_COMMAND value used for pushing with a per-service
 * deploy key (no known_hosts persistence — the key file is a temp file).
 */
export function buildGitSshCommand(keyPath: string): string {
  return `ssh -i ${keyPath} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null`;
}

export interface GitSyncOptions {
  workspace?: string;
  appIds?: number[];
  branch?: string;
  message?: string;
  direction: 'export' | 'import';
}

export interface GitStatus {
  repoUrl: string | null;
  branch: string | null;
  lastCommit: string | null;
  dirty: boolean;
}

/**
 * Ensure the local git repo cache for a service exists and is up to date.
 */
async function ensureRepo(
  serviceId: string,
  repoUrl: string | null,
  branch: string
): Promise<string> {
  const repoDir = path.join(GIT_CACHE_ROOT, serviceId, 'repo');
  await fs.mkdir(repoDir, { recursive: true });

  const gitDir = path.join(repoDir, '.git');
  const exists = await fs
    .access(gitDir)
    .then(() => true)
    .catch(() => false);

  if (!exists) {
    if (!repoUrl) {
      throw new Error('Git repository URL is not configured for this service');
    }
    await git(['clone', '--branch', branch, '--single-branch', repoUrl, repoDir]);
  } else {
    await git(['-C', repoDir, 'fetch', 'origin', branch]);
    await git(['-C', repoDir, 'checkout', branch]);
    await git(['-C', repoDir, 'reset', '--hard', `origin/${branch}`]);
  }

  return repoDir;
}

async function git(args: string[], env?: Record<string, string>): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    timeout: 120000,
    env: { ...process.env, ...env },
  });
  return stdout.trim();
}

async function writeDeployKeyTemp(keyContent: string): Promise<string> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'apex-git-key-'));
  const keyPath = path.join(tmpDir, 'deploy_key');
  await fs.writeFile(keyPath, keyContent, { mode: 0o600 });
  return keyPath;
}

async function cleanupTempDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

/**
 * Export APEX applications from the DB VM and commit them to git.
 */
export async function exportToGit(serviceId: string, options: GitSyncOptions): Promise<void> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');

  const config = (service.config as Record<string, unknown>) || {};
  const repoUrl = (config.git_repo_url as string) || null;
  const branch = options.branch || (config.git_branch as string) || 'main';
  const workspace = options.workspace || (config.workspace_name as string) || 'CENTRAL';
  const appIds = options.appIds || [];

  if (appIds.length === 0) {
    throw new Error('At least one application ID is required for export');
  }

  const targets = await resolveApexTargets(service);

  // Upload runtime script
  await uploadRuntimeScript(targets, 'apex-export.sh', '/tmp/apex-export.sh');

  // Run export on DB VM
  const appArgs = appIds.map(String).join(' ');
  await runOnDb(targets, `WORKSPACE=${workspace} /tmp/apex-export.sh ${appArgs}`, {
    timeout: 300000,
  });

  // Locate the export directory (last line of output)
  const { stdout: exportInfo } = await runOnDb(targets, 'ls -td /tmp/apex_export_* | head -1');
  const exportDir = exportInfo.trim();
  if (!exportDir) throw new Error('Export directory not found on DB VM');

  // Create tarball on DB VM
  const tarball = `/tmp/apex-export-${serviceId}-${Date.now()}.tar.gz`;
  await runOnDb(targets, `tar -czf ${tarball} -C ${exportDir} .`);

  // Download tarball to api container
  const localTar = path.join(os.tmpdir(), path.basename(tarball));
  await execFileAsync('scp', [...targets.scpArgs, `deploy@${targets.dbIp}:${tarball}`, localTar], {
    timeout: 120000,
  });

  // Cleanup remote
  await runOnDb(targets, `rm -rf ${exportDir} ${tarball} /tmp/apex-export.sh`).catch(() => {});

  // Prepare git repo
  const repoDir = await ensureRepo(serviceId, repoUrl, branch);

  // Extract tarball into repo
  const extractDir = path.join(os.tmpdir(), `apex-extract-${serviceId}-${Date.now()}`);
  await fs.mkdir(extractDir, { recursive: true });
  await execFileAsync('tar', ['-xzf', localTar, '-C', extractDir], { timeout: 60000 });

  // Move exported apps into repo root
  for (const appId of appIds) {
    const src = path.join(extractDir, `f${appId}`);
    const dst = path.join(repoDir, `f${appId}`);
    await fs.rm(dst, { recursive: true, force: true }).catch(() => {});
    await fs.rename(src, dst);
  }

  // Git commit
  await git(['-C', repoDir, 'add', '.']);
  const status = await git(['-C', repoDir, 'status', '--porcelain']);
  if (!status) {
    return; // nothing to commit
  }

  const message = options.message || `APEX export: apps ${appIds.join(', ')}`;
  await git(['-C', repoDir, 'commit', '-m', message]);

  // Push if remote configured
  if (repoUrl) {
    const secretsMgr = await getSecretsManager();
    let deployKeyPath: string | null = null;
    try {
      if (secretsMgr) {
        const svcSecrets = await secretsMgr.readServiceSecrets('apex', serviceId);
        const keyContent = svcSecrets?.git_deploy_key;
        if (keyContent) {
          deployKeyPath = await writeDeployKeyTemp(keyContent);
          await git(['-C', repoDir, 'push', 'origin', branch], {
            GIT_SSH_COMMAND: buildGitSshCommand(deployKeyPath),
          });
        }
      }
    } finally {
      if (deployKeyPath) await cleanupTempDir(path.dirname(deployKeyPath));
    }
  }

  await fs.rm(localTar, { force: true }).catch(() => {});
  await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
}

/**
 * Import APEX applications from git into the DB VM.
 */
export async function importFromGit(serviceId: string, options: GitSyncOptions): Promise<void> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');

  const config = (service.config as Record<string, unknown>) || {};
  const repoUrl = (config.git_repo_url as string) || null;
  const branch = options.branch || (config.git_branch as string) || 'main';
  const workspace = options.workspace || (config.workspace_name as string) || 'CENTRAL';

  const repoDir = await ensureRepo(serviceId, repoUrl, branch);

  // Determine which apps to import
  let appIds = options.appIds || [];
  if (appIds.length === 0) {
    const entries = await fs.readdir(repoDir, { withFileTypes: true });
    appIds = parseAppDirNames(entries.filter((e) => e.isDirectory()).map((e) => e.name));
  }

  if (appIds.length === 0) {
    throw new Error('No application directories found in repository');
  }

  const targets = await resolveApexTargets(service);

  // Create staging directory on DB VM
  const stagingDir = `/tmp/apex-import-${serviceId}-${Date.now()}`;
  await runOnDb(targets, `mkdir -p ${stagingDir}`);

  // Upload apps to DB VM
  for (const appId of appIds) {
    const src = path.join(repoDir, `f${appId}`);
    await fs.access(src);
    const tarball = path.join(os.tmpdir(), `f${appId}-${Date.now()}.tar.gz`);
    await execFileAsync('tar', ['-czf', tarball, '-C', src, '.'], { timeout: 60000 });
    await scpToDb(targets, tarball, `${stagingDir}/f${appId}.tar.gz`);
    await runOnDb(
      targets,
      `mkdir -p ${stagingDir}/f${appId} && tar -xzf ${stagingDir}/f${appId}.tar.gz -C ${stagingDir}/f${appId}`
    );
    await fs.rm(tarball, { force: true }).catch(() => {});
  }

  // Upload import script
  await uploadRuntimeScript(targets, 'apex-import.sh', '/tmp/apex-import.sh');

  // Run import
  const appArgs = appIds.map(String).join(' ');
  await runOnDb(targets, `WORKSPACE=${workspace} /tmp/apex-import.sh ${stagingDir} ${appArgs}`, {
    timeout: 600000,
  });

  // Cleanup
  await runOnDb(targets, `rm -rf ${stagingDir} /tmp/apex-import.sh`).catch(() => {});
}

/**
 * Get git repository status for a service.
 */
export async function gitStatus(serviceId: string): Promise<GitStatus> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');

  const config = (service.config as Record<string, unknown>) || {};
  const repoUrl = (config.git_repo_url as string) || null;
  const branch = (config.git_branch as string) || 'main';

  const repoDir = path.join(GIT_CACHE_ROOT, serviceId, 'repo');
  const gitDir = path.join(repoDir, '.git');
  const exists = await fs
    .access(gitDir)
    .then(() => true)
    .catch(() => false);

  if (!exists) {
    return { repoUrl, branch, lastCommit: null, dirty: false };
  }

  try {
    const lastCommit = await git(['-C', repoDir, 'log', '-1', '--format=%H %s']);
    const status = await git(['-C', repoDir, 'status', '--porcelain']);
    return {
      repoUrl,
      branch,
      lastCommit,
      dirty: status.length > 0,
    };
  } catch {
    return { repoUrl, branch, lastCommit: null, dirty: false };
  }
}
