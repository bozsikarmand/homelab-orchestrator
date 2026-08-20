/**
 * Git-based application deployment onto a shared Docker Host (mini-PaaS).
 *
 * No terraform: apps are containers on the docker-host VM. The pipeline:
 * clone/pull in the API container (deploy key from OpenBao) → rsync the tree
 * to the host → podman build → replace the running container → DNS/ingress.
 *
 * service.outputs carries: docker_host_id, app_port_host, commit_sha,
 * previous_sha, container_name, image_tag. service.config.hostname holds the
 * computed public hostname after the first deploy.
 */

import { serviceRepository } from '../../repositories/service.js';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getSecretsManager } from '../secrets-manager.js';
import { getConfigService } from '../config.js';
import { JobLogger } from '../../jobs/log.js';
import { buildSshArgs, resolveProviderKeyPath, sshExec } from '../deploy/ssh.js';
import { buildGitSshCommand } from '../apex/git.js';
import { configureServiceDns, cleanupServiceDns } from '../deploy/cloudflare.js';
import { getCloudflareConfigForOrg, getCloudflareTokenForOrg } from '../cloudflare.js';
import { getServiceDefinition } from '../catalog.js';
import { verifyImageSignature } from './image-verification.js';
import type { Service } from '../../generated/prisma/client.js';
import { request as httpsRequest } from 'https';
import { request as httpRequest } from 'http';
import { AppError } from '../../middleware/error.js';

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Input validation helpers (F-P2-002 / F-P2-016)
// ---------------------------------------------------------------------------

const SAFE_NAME_RE = /^[a-zA-Z0-9_-]+$/;

function assertSafeName(value: string, field: string): void {
  if (!SAFE_NAME_RE.test(value)) {
    throw new AppError(400, `Invalid ${field}: contains unsafe characters`, 'INVALID_INPUT');
  }
}

/**
 * Validate an OCI image reference enough to prevent shell metacharacter
 * injection while accepting registry/repo:tag and digest forms.
 */
export function validateImageRef(ref: string): void {
  // Reject obvious shell metacharacters first.
  if (/[;|&$`"'<>\r\n\s]/.test(ref)) {
    throw new AppError(400, `Invalid image reference: shell metacharacters`, 'INVALID_IMAGE_REF');
  }
  // OCI-ish grammar: optional registry[:port]/, then path components, optional
  // :tag or @digest. This is intentionally permissive to avoid breaking valid
  // refs while still rejecting command-injection payloads.
  const ociRe =
    /^(?:(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*(?::[0-9]+)?)\/)?[a-z0-9]+(?:(?:[_.-]{0,1})[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[_.-]{0,1})[a-z0-9]+)*)*(?::[\w][\w.-]{0,127})?(?:@[a-zA-Z0-9]+[-_=.a-zA-Z0-9]*:[a-zA-Z0-9=_-]+)?$/;
  if (!ociRe.test(ref)) {
    throw new AppError(400, `Invalid image reference: ${ref}`, 'INVALID_IMAGE_REF');
  }
}

function validateHostAddress(ip: string): void {
  if (!ip || /[;|&$`"'<>\r\n\s]/.test(ip)) {
    throw new AppError(400, `Invalid host address: ${ip}`, 'INVALID_HOST_ADDRESS');
  }
}

/**
 * Parse user-supplied env_vars into validated KEY=VALUE pairs. Rejects keys
 * that are not valid POSIX-like environment variable names and values that
 * contain forbidden characters.
 */
export function parseEnvVars(envVars: string): string[] {
  const lines = envVars.split(/\r?\n/).filter((line) => line.trim() !== '');
  const out: string[] = [];
  const keyRe = /^[A-Z_][A-Z0-9_]*$/;
  for (const line of lines) {
    const eq = line.indexOf('=');
    if (eq === -1) {
      throw new AppError(400, `Invalid env var line (missing =): ${line}`, 'INVALID_ENV_VAR');
    }
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1);
    if (!keyRe.test(key)) {
      throw new AppError(400, `Invalid env var name: ${key}`, 'INVALID_ENV_VAR');
    }
    if (value.includes('\n') || value.includes('\0')) {
      throw new AppError(400, `Invalid env var value for ${key}`, 'INVALID_ENV_VAR');
    }
    out.push(`${key}=${value}`);
  }
  return out;
}

function shellEscape(arg: string): string {
  if (/^[a-zA-Z0-9_./:=@-]+$/.test(arg)) {
    return arg;
  }
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

const APP_CACHE_ROOT = process.env.APP_GIT_CACHE || '/data/app-git';
const APP_PORT_RANGE_START = 10000;
const APP_PORT_RANGE_END = 10100;

type AppConfig = {
  git_repo_url?: string;
  git_branch?: string;
  image?: string;
  docker_host_service_id?: string;
  app_port?: string;
  hostname?: string;
  env_vars?: string;
  webhook_secret?: string;
  git_provider?: 'auto' | 'github' | 'gitlab';
  git_status_token?: string;
};

type AppOutputs = {
  docker_host_id?: string;
  app_port_host?: number;
  commit_sha?: string;
  previous_sha?: string;
  container_name?: string;
  image_tag?: string;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function git(args: string[], env?: Record<string, string>): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    timeout: 120000,
    env: { ...process.env, ...env },
  });
  return stdout.trim();
}

async function resolveDockerHost(service: Service, config: AppConfig): Promise<Service> {
  if (config.docker_host_service_id) {
    const host = await serviceRepository.findUnique({
      where: { id: config.docker_host_service_id },
    });
    if (!host || host.catalogSlug !== 'docker-host' || host.status !== 'RUNNING') {
      throw new Error('Selected Docker Host service is not running');
    }
    return host;
  }

  const hosts = await serviceRepository.findMany({
    where: { orgId: service.orgId, catalogSlug: 'docker-host', status: 'RUNNING' },
    orderBy: { createdAt: 'asc' },
  });
  if (hosts.length === 0) {
    throw new Error(
      'No running Docker Host in this organization — deploy a "Docker Host (App Platform)" service first'
    );
  }
  return hosts[0];
}

async function hostSsh(host: Service): Promise<{ sshArgs: string[]; target: string; ip: string }> {
  const full = await serviceRepository.findUnique({
    where: { id: host.id },
    include: { server: { include: { provider: true } } },
  });
  const ip = full!.ipAddress;
  if (!ip) throw new Error('Docker Host has no IP address');
  validateHostAddress(ip);
  const keyPath = await resolveProviderKeyPath();
  const creds = (full!.server?.provider?.credentials ?? {}) as Record<string, unknown>;
  const jumpHost = creds.sshJumpHost as string | undefined;
  const sshArgs = buildSshArgs(keyPath, jumpHost, keyPath);
  return { sshArgs, target: `deploy@${ip}`, ip };
}

async function runOnHost(
  host: Service,
  command: string,
  timeout = 300000
): Promise<{ stdout: string; stderr: string }> {
  const { sshArgs, target } = await hostSsh(host);
  return sshExec(sshArgs, target, command, { timeout });
}

/**
 * Execute a remote command via SSH using an argument array. The executable
 * and each argument are shell-escaped before being sent to the remote host,
 * preventing command injection through user-controlled values (F-P2-002).
 */
async function runRemote(
  host: Service,
  executable: string,
  args: string[],
  options?: { timeout?: number; ignoreError?: boolean }
): Promise<{ stdout: string; stderr: string }> {
  const { sshArgs, target } = await hostSsh(host);
  const remote = [executable, ...args].map(shellEscape).join(' ');
  try {
    return await sshExec(sshArgs, target, remote, { timeout: options?.timeout });
  } catch (err) {
    if (options?.ignoreError) {
      return { stdout: '', stderr: err instanceof Error ? err.message : String(err) };
    }
    throw err;
  }
}

async function allocatePort(service: Service, host: Service): Promise<number> {
  const used = new Set<number>();
  const apps = await serviceRepository.findMany({
    where: { orgId: service.orgId, catalogSlug: 'app' },
    select: { outputs: true },
  });
  for (const app of apps) {
    const outputs = (app.outputs ?? {}) as AppOutputs;
    if (outputs.docker_host_id === host.id && typeof outputs.app_port_host === 'number') {
      used.add(outputs.app_port_host);
    }
  }
  for (let port = APP_PORT_RANGE_START; port <= APP_PORT_RANGE_END; port++) {
    if (!used.has(port)) return port;
  }
  throw new Error(
    `No free app port on Docker Host (range ${APP_PORT_RANGE_START}-${APP_PORT_RANGE_END} exhausted)`
  );
}

async function ensureRepo(
  serviceId: string,
  repoUrl: string,
  branch: string,
  deployKeyPath: string | null
): Promise<string> {
  const repoDir = path.join(APP_CACHE_ROOT, serviceId, 'repo');
  await fs.mkdir(repoDir, { recursive: true });
  const env = deployKeyPath ? { GIT_SSH_COMMAND: buildGitSshCommand(deployKeyPath) } : undefined;

  const exists = await fs
    .access(path.join(repoDir, '.git'))
    .then(() => true)
    .catch(() => false);
  if (!exists) {
    await git(['clone', '--branch', branch, '--single-branch', repoUrl, repoDir], env);
  } else {
    await git(['-C', repoDir, 'fetch', 'origin', branch], env);
    await git(['-C', repoDir, 'checkout', branch], env);
    await git(['-C', repoDir, 'reset', '--hard', `origin/${branch}`], env);
  }
  return repoDir;
}

async function writeDeployKeyTemp(keyContent: string): Promise<string> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'app-git-key-'));
  const keyPath = path.join(tmpDir, 'deploy_key');
  await fs.writeFile(keyPath, keyContent, { mode: 0o600 });
  return keyPath;
}

async function getDeployKey(serviceId: string): Promise<string | null> {
  const secretsMgr = await getSecretsManager();
  if (!secretsMgr) return null;
  const secrets = await secretsMgr.readServiceSecrets('app', serviceId);
  return secrets?.git_deploy_key ?? null;
}

async function pushEnvFile(host: Service, appDir: string, envVars: string): Promise<void> {
  const lines = parseEnvVars(envVars);
  assertSafeName(path.basename(appDir), 'app directory');
  const envPath = path.join(os.tmpdir(), `app-env-${Date.now()}`);
  await fs.writeFile(envPath, lines.join('\n') + '\n', { mode: 0o600 });
  const { sshArgs, target } = await hostSsh(host);
  await execFileAsync('scp', [...sshArgs, envPath, `${target}:${appDir}/app.env`], {
    timeout: 60000,
  });
  await runRemote(host, 'chmod', ['600', `${appDir}/app.env`]);
  await fs.rm(envPath, { force: true }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Deploy
// ---------------------------------------------------------------------------

/** Optional variant for preview deployments (PR previews). */
export interface DeployVariant {
  /** Fetchable refspec on origin, e.g. "pull/42/head" (GitHub) or "merge-requests/42/head" (GitLab) */
  refspec?: string;
  /** Local branch name to check the refspec out as, e.g. "pr-42" */
  refBranch?: string;
  /** Container/app-dir suffix, e.g. "-pr42" */
  suffix?: string;
  /** Explicit public hostname (previews) */
  hostname?: string;
  /** Allocate a fresh port instead of reusing the stable one */
  freshPort?: boolean;
  /** Job ID to link the preview record to (for logs / status checks) */
  jobId?: string;
}

export async function deployApp(
  serviceId: string,
  logger: JobLogger,
  variant?: DeployVariant
): Promise<void> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');
  const config = (service.config ?? {}) as AppConfig;
  const outputs = (service.outputs ?? {}) as AppOutputs;

  const imageRef = config.image?.trim() || null;
  if (!imageRef && !config.git_repo_url)
    throw new Error('Either git_repo_url or image must be configured');
  if (imageRef && variant?.refspec)
    throw new Error('Previews are only supported for git-built apps');
  const appPort = parseInt(config.app_port || '', 10);
  if (!appPort || appPort <= 0 || appPort > 65535)
    throw new Error('app_port must be a valid container port');

  const branch = config.git_branch || 'main';
  const host = await resolveDockerHost(service, config);
  const id8 = serviceId.slice(-8);
  const suffix = variant?.suffix ?? '';
  assertSafeName(id8, 'service id suffix');
  if (suffix) assertSafeName(suffix, 'preview suffix');
  const containerName = `app-${id8}${suffix}`;
  const appDir = `/opt/apps/${id8}${suffix}`;
  const isPreview = !!variant?.refspec;

  await logger.info(`Docker Host: ${host.name} (${host.ipAddress})`);

  let imageTag: string;
  let commitSha: string;

  const keyContent = imageRef ? null : await getDeployKey(serviceId);
  let deployKeyPath: string | null = null;
  try {
    if (imageRef) {
      // Pre-built image path — no git involved
      validateImageRef(imageRef);
      await logger.info(`Pulling image ${imageRef}...`);
      await runRemote(host, 'podman', ['pull', imageRef], { timeout: 600000 });
      // F-P4-003: verify the image signature before running it. This is a
      // no-op unless COSIGN_VERIFY=true and the certificate identity/issuer
      // are configured.
      await verifyImageSignature({ imageRef });
      imageTag = imageRef;
      commitSha = imageRef; // the image ref acts as the version marker
    } else {
      if (keyContent) deployKeyPath = await writeDeployKeyTemp(keyContent);
      await logger.info(`Fetching ${config.git_repo_url} (${branch})...`);
      const repoDir = await ensureRepo(serviceId, config.git_repo_url!, branch, deployKeyPath);
      const env = deployKeyPath
        ? { GIT_SSH_COMMAND: buildGitSshCommand(deployKeyPath) }
        : undefined;

      if (isPreview && variant?.refspec && variant.refBranch) {
        await logger.info(`Fetching preview ref ${variant.refspec}...`);
        await git(
          ['-C', repoDir, 'fetch', 'origin', `${variant.refspec}:${variant.refBranch}`],
          env
        );
        await git(['-C', repoDir, 'checkout', variant.refBranch], env);
      }

      commitSha = await git(['-C', repoDir, 'rev-parse', 'HEAD']);
      const sha8 = commitSha.slice(0, 8);
      await logger.info(`Commit: ${sha8}`);

      // Upload sources to the docker host
      await runRemote(host, 'mkdir', ['-p', appDir]);
      const { sshArgs, target } = await hostSsh(host);
      await logger.info('Uploading app sources...');
      const sshCmd = ['ssh', ...sshArgs].map(shellEscape).join(' ');
      await execFileAsync(
        'rsync',
        [
          '-az',
          '--delete',
          '--exclude',
          '.git',
          '--protect-args',
          '-L', // follow symlinks — a checked-out preview branch shares the repo dir
          '-e',
          sshCmd,
          `${repoDir}/`,
          `${target}:${appDir}/`,
        ],
        { timeout: 600000 }
      );

      // Build on the host
      imageTag = `${containerName}:${sha8}`;
      await logger.info(`Building image ${imageTag}...`);
      await runRemote(host, 'podman', ['build', '-t', imageTag, appDir], { timeout: 1200000 });

      // Return the shared repo cache to the main branch after preview builds
      if (isPreview) {
        await git(['-C', repoDir, 'checkout', branch], env).catch(() => {});
      }
    }

    // Env file (both paths)
    await runRemote(host, 'mkdir', ['-p', appDir]);
    if (config.env_vars?.trim()) {
      await pushEnvFile(host, appDir, config.env_vars.trim());
    } else {
      await runRemote(host, 'rm', ['-f', `${appDir}/app.env`]);
    }

    // 5. Port + hostname
    const hostPort = variant?.freshPort
      ? await allocatePort(service, host)
      : (outputs.app_port_host ?? (await allocatePort(service, host)));
    const configService = getConfigService();
    const orgDomain = await configService.getOrgDomain(service.orgId);
    const hostname = variant?.hostname ?? config.hostname ?? `app-${id8}.${orgDomain}`;

    // 6. Replace the running container
    await logger.info(`Starting container on port ${hostPort}...`);
    const runArgs = [
      'run',
      '-d',
      '--name',
      containerName,
      '--restart',
      'unless-stopped',
      '-p',
      `${hostPort}:${appPort}`,
    ];
    if (config.env_vars?.trim()) {
      runArgs.push('--env-file', `${appDir}/app.env`);
    }
    runArgs.push(imageTag);
    await runRemote(host, 'podman', ['rm', '-f', containerName], { ignoreError: true });
    await runRemote(host, 'podman', runArgs);

    // 7. Persist state
    if (isPreview) {
      const previews = Array.isArray((outputs as any).previews)
        ? [...(outputs as any).previews]
        : [];
      const pr = variant!.refBranch!.replace(/^pr-/, '');
      const idx = previews.findIndex((p: any) => String(p.pr) === pr);
      const record = {
        pr,
        sha: commitSha,
        port: hostPort,
        hostname,
        container: containerName,
        image: imageTag,
        deployedAt: new Date().toISOString(),
        jobId: variant?.jobId,
      };
      if (idx >= 0) previews[idx] = record;
      else previews.push(record);
      await serviceRepository.update({
        where: { id: serviceId },
        data: { outputs: { ...outputs, previews } as any },
      });
    } else {
      const newOutputs: AppOutputs = {
        docker_host_id: host.id,
        app_port_host: hostPort,
        commit_sha: commitSha,
        previous_sha:
          outputs.commit_sha && outputs.commit_sha !== commitSha
            ? outputs.commit_sha
            : outputs.previous_sha,
        container_name: containerName,
        image_tag: imageTag,
        previews: (outputs as any).previews,
      } as AppOutputs;
      await serviceRepository.update({
        where: { id: serviceId },
        data: {
          ipAddress: host.ipAddress,
          outputs: newOutputs as any,
          config: { ...config, hostname } as any,
        },
      });
    }

    // 8. Public ingress via Cloudflare tunnel
    try {
      const definition = await getServiceDefinition('app');
      if (definition) {
        await configureServiceDns(
          { ...service, config: { ...config, hostname } } as Service,
          definition,
          host.ipAddress!,
          logger,
          hostPort
        );
      }
    } catch (err: any) {
      await logger.warn(`CF DNS setup failed (non-critical): ${err.message}`);
    }

    await logger.info(
      `App deployed: https://${hostname} → :${hostPort} (${imageRef ?? commitSha.slice(0, 8)})`
    );
  } finally {
    if (deployKeyPath)
      await fs.rm(path.dirname(deployKeyPath), { recursive: true, force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Rollback (to previous_sha — fast path reuses the still-present image)
// ---------------------------------------------------------------------------

export async function rollbackApp(serviceId: string, logger: JobLogger): Promise<void> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');
  const config = (service.config ?? {}) as AppConfig;
  const outputs = (service.outputs ?? {}) as AppOutputs;

  if (!outputs.previous_sha) throw new Error('No previous deployment to roll back to');
  if (!outputs.docker_host_id || !outputs.app_port_host || !outputs.container_name) {
    throw new Error('App has not been deployed yet');
  }

  const host = await serviceRepository.findUnique({ where: { id: outputs.docker_host_id } });
  if (!host) throw new Error('Docker Host service no longer exists');

  assertSafeName(outputs.container_name, 'container name');
  const prevSha = outputs.previous_sha;
  const prevSha8 = prevSha.slice(0, 8);
  const prevImage = `${outputs.container_name}:${prevSha8}`;

  await logger.info(`Rolling back to ${prevSha8}...`);

  // Fast path: the previous image is still on the host — just restart it
  let imageExists = false;
  try {
    await runRemote(host, 'podman', ['image', 'exists', prevImage]);
    imageExists = true;
  } catch {
    imageExists = false;
  }
  if (!imageExists) {
    throw new Error(
      `Previous image ${prevImage} no longer exists on the host — redeploy that commit instead`
    );
  }

  const appPort = parseInt(config.app_port || '', 10);
  const id8 = serviceId.slice(-8);
  const runArgs = [
    'run',
    '-d',
    '--name',
    outputs.container_name,
    '--restart',
    'unless-stopped',
    '-p',
    `${outputs.app_port_host}:${appPort}`,
  ];
  if (config.env_vars?.trim()) {
    runArgs.push('--env-file', `/opt/apps/${id8}/app.env`);
  }
  runArgs.push(prevImage);
  await runRemote(host, 'podman', ['rm', '-f', outputs.container_name], { ignoreError: true });
  await runRemote(host, 'podman', runArgs);

  const newOutputs: AppOutputs = {
    ...outputs,
    commit_sha: prevSha,
    previous_sha: outputs.commit_sha,
    image_tag: prevImage,
  };
  await serviceRepository.update({
    where: { id: serviceId },
    data: { outputs: newOutputs as any },
  });

  await logger.info(`Rolled back to ${prevSha8}`);
}

// ---------------------------------------------------------------------------
// Preview status checks (GitHub / GitLab)
// ---------------------------------------------------------------------------

function parseGitRepoUrl(
  repoUrl: string
): { owner?: string; repo?: string; projectPath?: string } | null {
  try {
    // SSH: git@github.com:owner/repo.git
    // HTTPS: https://github.com/owner/repo.git
    // GitLab SSH: git@gitlab.com:group/project.git
    // GitLab HTTPS: https://gitlab.com/group/project.git
    const sshMatch = repoUrl.match(/git@[^:]+:(.+?)\.git?$/);
    if (sshMatch) {
      const path = sshMatch[1];
      if (repoUrl.includes('github.com')) {
        const [owner, repo] = path.split('/');
        return { owner, repo };
      }
      return { projectPath: path };
    }
    const url = new URL(repoUrl);
    const path = url.pathname.replace(/^\//, '').replace(/\.git$/, '');
    if (url.hostname === 'github.com') {
      const [owner, repo] = path.split('/');
      return { owner, repo };
    }
    return { projectPath: path };
  } catch {
    return null;
  }
}

async function httpJsonRequest(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: unknown
): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? httpsRequest : httpRequest;
    const req = client(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          resolve();
        } else {
          reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`));
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

export async function postPreviewStatus(
  service: Service,
  provider: 'github' | 'gitlab' | null | undefined,
  sha: string,
  state: 'pending' | 'success' | 'failure',
  hostname: string,
  logger: JobLogger,
  description?: string
): Promise<void> {
  if (!provider || !sha) return;

  const config = (service.config ?? {}) as AppConfig;
  const token = config.git_status_token as string | undefined;
  if (!token) return;

  const repo = parseGitRepoUrl(config.git_repo_url || '');
  if (!repo) {
    await logger.warn(`Could not parse git repo URL for status check`);
    return;
  }

  const url = `https://${hostname}`;
  const ctx = 'homelab/preview';
  const desc =
    description ||
    (state === 'pending'
      ? 'Preview deploying...'
      : state === 'success'
        ? 'Preview ready'
        : 'Preview deploy failed');

  try {
    if (provider === 'github' && repo.owner && repo.repo) {
      await httpJsonRequest(
        `https://api.github.com/repos/${repo.owner}/${repo.repo}/statuses/${sha}`,
        'POST',
        {
          Authorization: `token ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'homelab-orchestrator',
          'Content-Type': 'application/json',
        },
        { state, target_url: url, description: desc, context: ctx }
      );
      await logger.info(`GitHub status updated: ${state} for ${sha}`);
    } else if (provider === 'gitlab' && repo.projectPath) {
      const encodedPath = encodeURIComponent(repo.projectPath);
      await httpJsonRequest(
        `https://gitlab.com/api/v4/projects/${encodedPath}/statuses/${sha}`,
        'POST',
        {
          'PRIVATE-TOKEN': token,
          'Content-Type': 'application/json',
        },
        {
          state: state === 'pending' ? 'running' : state === 'success' ? 'success' : 'failed',
          target_url: url,
          description: desc,
          name: ctx,
        }
      );
      await logger.info(`GitLab status updated: ${state} for ${sha}`);
    }
  } catch (err: any) {
    await logger.warn(`Preview status update failed: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Preview cleanup (PR closed/merged)
// ---------------------------------------------------------------------------

export async function destroyPreview(
  serviceId: string,
  pr: string,
  logger: JobLogger
): Promise<void> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');
  const outputs = (service.outputs ?? {}) as AppOutputs & { previews?: any[] };

  const previews = Array.isArray(outputs.previews) ? outputs.previews : [];
  const preview = previews.find((p: any) => String(p.pr) === String(pr));
  if (!preview) {
    await logger.info(`No preview found for PR #${pr} — nothing to clean up`);
    return;
  }

  // Remove container + app dir on the host
  if (outputs.docker_host_id) {
    const host = await serviceRepository.findUnique({ where: { id: outputs.docker_host_id } });
    if (host) {
      assertSafeName(preview.container, 'preview container');
      await runRemote(host, 'podman', ['rm', '-f', preview.container], { ignoreError: true }).catch(
        (e) => logger.warn(`Container removal failed: ${e.message}`)
      );
      const id8 = serviceId.slice(-8);
      assertSafeName(pr, 'preview PR number');
      await runRemote(host, 'rm', ['-rf', `/opt/apps/${id8}-pr${pr}`], { ignoreError: true }).catch(
        () => {}
      );
      await logger.info(`Removed preview container ${preview.container}`);
    }
  }

  // Remove DNS record + tunnel ingress for the preview hostname
  try {
    const cfConfig = await getCloudflareConfigForOrg(service.orgId);
    const cfToken = await getCloudflareTokenForOrg(service.orgId);
    if (cfConfig?.zoneId && cfConfig.accountId && cfToken) {
      const { CloudflareClient } = await import('../cloudflare.js');
      const cf = new CloudflareClient(cfToken);
      const records = await cf.listDnsRecords(cfConfig.zoneId, 'CNAME').catch(() => [] as any[]);
      const record = records.find((r: any) => r.name === preview.hostname);
      if (record) {
        await cf.deleteDnsRecord(cfConfig.zoneId, record.id);
        await logger.info(`CF DNS removed: ${preview.hostname}`);
      }
      if (cfConfig.tunnelId) {
        await cf
          .removeIngressRule(cfConfig.accountId, cfConfig.tunnelId, preview.hostname)
          .catch(() => {});
      }
    }
  } catch (err: any) {
    await logger.warn(`CF cleanup failed (non-critical): ${err.message}`);
  }

  // Drop from the previews array
  const next = previews.filter((p: any) => String(p.pr) !== String(pr));
  await serviceRepository.update({
    where: { id: serviceId },
    data: { outputs: { ...outputs, previews: next } as any },
  });

  await logger.info(`Preview for PR #${pr} destroyed`);
}

// ---------------------------------------------------------------------------
// Destroy (container + app dir + DNS + secrets)
// ---------------------------------------------------------------------------

export async function destroyApp(serviceId: string, logger: JobLogger): Promise<void> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');
  const outputs = (service.outputs ?? {}) as AppOutputs & { previews?: any[] };

  // Clean up any PR previews first (containers + preview DNS)
  if (Array.isArray(outputs.previews)) {
    for (const preview of outputs.previews) {
      await destroyPreview(serviceId, String(preview.pr), logger).catch((e) =>
        logger.warn(`Preview cleanup failed for PR #${preview.pr}: ${e.message}`)
      );
    }
  }

  if (outputs.docker_host_id && outputs.container_name) {
    const host = await serviceRepository.findUnique({ where: { id: outputs.docker_host_id } });
    if (host) {
      assertSafeName(outputs.container_name, 'container name');
      const id8 = serviceId.slice(-8);
      await logger.info(`Removing container ${outputs.container_name} on ${host.name}...`);
      await runRemote(host, 'podman', ['rm', '-f', outputs.container_name], {
        ignoreError: true,
      }).catch((e) => logger.warn(`Container removal failed: ${e.message}`));
      await runRemote(host, 'rm', ['-rf', `/opt/apps/${id8}`], { ignoreError: true }).catch(
        () => {}
      );
      await runRemote(host, 'podman', ['image', 'prune', '-f'], { ignoreError: true }).catch(
        () => {}
      );
    }
  }

  try {
    await cleanupServiceDns(service, logger);
  } catch (err: any) {
    await logger.warn(`CF cleanup failed (non-critical): ${err.message}`);
  }

  const secretsMgr = await getSecretsManager();
  if (secretsMgr) {
    await secretsMgr.deleteServiceSecrets('app', serviceId).catch(() => {});
  }

  // Local repo cache
  await fs
    .rm(path.join(APP_CACHE_ROOT, serviceId), { recursive: true, force: true })
    .catch(() => {});

  // Same contract as the terraform destroy flow: the service row is deleted
  await serviceRepository.delete({ where: { id: serviceId } });

  await logger.info('App destroyed');
}
