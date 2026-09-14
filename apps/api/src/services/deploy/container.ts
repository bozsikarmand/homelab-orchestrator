/**
 * Container-mode deployment driver.
 *
 * Deploys a service as a rootless Podman container on a shared Container Host
 * instead of provisioning a dedicated Proxmox VM. It allocates a unique host
 * port, renders the compose YAML + .env, uploads both via SSH, and runs
 * `podman compose up -d` on the host.
 */

import { containerHostPortRepository } from '../../repositories/containerHostPort.js';
import { serviceRepository } from '../../repositories/service.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { parse, stringify } from 'yaml';
import { randomBytes } from 'crypto';
import type { Service, Provider, ContainerHost } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import { SERVICES_DIR } from '../catalog.js';
import { prisma } from '../../lib/prisma.js';
import { JobLogger } from '../../jobs/log.js';
import { buildSshArgs, resolveProviderKeyPath } from './ssh.js';
import { getServicePort } from './utils.js';
import { getConfigService } from '../config.js';

const execFileAsync = promisify(execFile);

export type ContainerDeployResult = {
  ipAddress: string;
  hostPort: number;
  outputs: Record<string, unknown>;
};

function generatePassword(length = 32): string {
  return randomBytes(Math.ceil((length * 3) / 4))
    .toString('base64url')
    .substring(0, length);
}

/**
 * Prepare effective service config, auto-generating values for variables
 * marked with generate: true.
 */
export function prepareEffectiveConfig(
  definition: ServiceDefinition,
  config: Record<string, unknown>
): Record<string, unknown> {
  const effective = { ...config };
  for (const variable of definition.variables ?? []) {
    if (variable.generate && !effective[variable.name]) {
      if (variable.showWhen) {
        const conditionValue = effective[variable.showWhen.field];
        const expected = variable.showWhen.value;
        const matches = Array.isArray(expected)
          ? expected.includes(conditionValue as string | boolean)
          : conditionValue === expected;
        if (!matches) continue;
      }
      const len = variable.generateLength || 24;
      effective[variable.name] = generatePassword(len);
    }
  }
  return effective;
}

/**
 * Allocate a free port on the container host and record it in the DB.
 */
async function allocateContainerPort(containerHostId: string, serviceId: string): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const host = await tx.containerHost.findUnique({
      where: { id: containerHostId },
      include: { ports: true },
    });
    if (!host) throw new Error('Container host not found');

    const occupied = new Set(host.ports.map((p) => p.port));
    for (let port = host.portRangeStart; port <= host.portRangeEnd; port++) {
      if (!occupied.has(port)) {
        await tx.containerHostPort.create({
          data: { containerHostId, port, serviceId },
        });
        await tx.containerHost.update({
          where: { id: containerHostId },
          data: { nextPort: port + 1 },
        });
        return port;
      }
    }
    throw new Error('No free port available in container host range');
  });
}

/**
 * Build the compose YAML and .env content for a container-mode service.
 * Exported for unit testing the rendering rules.
 */
export async function buildContainerArtifacts(
  definition: ServiceDefinition,
  config: Record<string, unknown>,
  service: Service,
  allocatedPort: number
): Promise<{ composeYaml: string; envContent: string }> {
  const composePath = join(SERVICES_DIR, definition.slug, 'compose.yaml');
  let compose: Record<string, unknown>;
  try {
    const raw = await readFile(composePath, 'utf-8');
    compose = parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error(`compose.yaml not found for ${definition.slug}`);
  }

  const services = (compose.services ?? {}) as Record<string, Record<string, unknown>>;
  const mainServiceNames = Object.keys(services);
  if (mainServiceNames.length === 0) throw new Error('No services defined in compose.yaml');

  const mainName = mainServiceNames[0];
  const mainService = services[mainName];

  // Rewrite host-side volume paths so they live under the service workspace on
  // the container host. Coolify compose files often use absolute paths like
  // /service-name/config; we map those to /opt/services/<id>/service-name/config
  // so data persists and directories can be created on demand.
  const serviceWorkDir = `/opt/services/${service.id}`;
  const rewriteHostPath = (hostPath: string): string => {
    if (hostPath.startsWith('/')) return `${serviceWorkDir}${hostPath}`;
    if (hostPath.includes('/')) {
      // Normalize a leading ./ so the rewritten path stays clean.
      return `${serviceWorkDir}/${hostPath.replace(/^\.\//, '')}`;
    }
    // Looks like a named volume; leave it untouched.
    return hostPath;
  };
  for (const svc of Object.values(services)) {
    const volumes = (svc.volumes ?? []) as Array<string | Record<string, unknown>>;
    svc.volumes = volumes.map((vol) => {
      if (typeof vol === 'string') {
        const parts = vol.split(':');
        if (parts.length >= 2) {
          parts[0] = rewriteHostPath(parts[0]);
          return parts.join(':');
        }
        return vol;
      }
      if (vol && typeof vol === 'object' && 'source' in vol) {
        const source = String(vol.source);
        if (source) {
          vol.source = rewriteHostPath(source);
        }
      }
      return vol;
    });
  }

  // Expose the main service on the allocated host port.
  const appPort = definition.ports?.[0]?.port ?? getServicePort(definition.slug);
  if (!mainService.ports) mainService.ports = [];
  (mainService.ports as string[]).push(`${allocatedPort}:${appPort}`);

  // Build .env from config + generated placeholders.
  const env: Record<string, string> = {
    HOST_PORT: String(allocatedPort),
  };

  for (const variable of definition.variables ?? []) {
    const value = config[variable.name];
    if (value !== undefined && value !== null && value !== '') {
      env[variable.name] = String(value);
    }
  }

  // Add SERVICE_FQDN_<MAIN> so Coolify-style containers know their public URL.
  const fqdnVar = `SERVICE_FQDN_${mainName.toUpperCase()}`;
  if (!env[fqdnVar]) {
    const orgDomain = await getConfigService().getOrgDomain(service.orgId);
    const hostname =
      (config.hostname as string) || `${definition.slug}.${orgDomain || 'localhost'}`;
    env[fqdnVar] = `https://${hostname}`;
  }

  // Generate SERVICE_PASSWORD_* and SERVICE_USER_* placeholders referenced in compose.
  const composeStr = stringify(compose);
  for (const match of composeStr.matchAll(/\$SERVICE_PASSWORD_([A-Za-z0-9_]+)/g)) {
    const key = `SERVICE_PASSWORD_${match[1]}`;
    if (!env[key]) env[key] = generatePassword(32);
  }
  for (const match of composeStr.matchAll(/\$SERVICE_USER_([A-Za-z0-9_]+)/g)) {
    const key = `SERVICE_USER_${match[1]}`;
    if (!env[key]) env[key] = match[1].toLowerCase();
  }

  // Also check plain environment list references (Coolify lists vars without $).
  for (const svc of Object.values(services)) {
    const envList = (svc.environment ?? []) as Array<string | { name?: string }>;
    for (const item of envList) {
      const name = typeof item === 'string' ? item.split('=')[0] : item.name;
      if (!name) continue;
      if (name.startsWith('SERVICE_PASSWORD_') && !env[name]) {
        env[name] = generatePassword(32);
      }
      if (name.startsWith('SERVICE_USER_') && !env[name]) {
        env[name] = name.replace('SERVICE_USER_', '').toLowerCase();
      }
    }
  }

  return {
    composeYaml: stringify(compose),
    envContent:
      Object.entries(env)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n') + '\n',
  };
}

/**
 * Run an SSH command against the container host as the deploy user.
 */
async function sshToHost(
  sshArgs: string[],
  ip: string,
  command: string,
  options?: { timeout?: number }
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('ssh', [...sshArgs, `deploy@${ip}`, command], {
    timeout: options?.timeout ?? 30000,
  });
}

/**
 * Wait for the deployed container to become healthy.
 */
async function waitForContainerHealth(
  sshArgs: string[],
  ip: string,
  definition: ServiceDefinition,
  logger: JobLogger,
  signal?: AbortSignal
): Promise<{ healthy: boolean; reason?: string }> {
  const health = definition.healthCheck;
  if (!health) return { healthy: true };

  const maxAttempts = 30;
  const intervalMs = 5000;
  for (let i = 0; i < maxAttempts; i++) {
    if (signal?.aborted) return { healthy: false, reason: 'aborted' };

    try {
      if (health.type === 'tcp') {
        await sshToHost(
          sshArgs,
          ip,
          `timeout 5 bash -c 'until nc -z localhost ${health.port}; do sleep 1; done'`,
          { timeout: 10000 }
        );
      } else {
        const path = health.path || '/';
        await sshToHost(sshArgs, ip, `curl -fsS http://localhost:${health.port}${path}`, {
          timeout: 10000,
        });
      }
      return { healthy: true };
    } catch {
      await logger.info(`Health check pending (${i + 1}/${maxAttempts})...`);
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }
  return { healthy: false, reason: 'health check timed out' };
}

/**
 * Deploy a service as a container on the given Container Host.
 */
export async function deployContainer(
  service: Service,
  definition: ServiceDefinition,
  containerHost: ContainerHost,
  provider: Provider,
  logger: JobLogger,
  signal?: AbortSignal
): Promise<ContainerDeployResult> {
  const effectiveConfig = prepareEffectiveConfig(
    definition,
    (service.config as Record<string, unknown>) || {}
  );

  await logger.info(`Allocating container port on ${containerHost.name}...`);
  const allocatedPort = await allocateContainerPort(containerHost.id, service.id);

  await logger.info(`Rendering compose artifacts for ${definition.name}...`);
  const { composeYaml, envContent } = await buildContainerArtifacts(
    definition,
    effectiveConfig,
    service,
    allocatedPort
  );

  const creds = provider.credentials as Record<string, unknown>;
  const jumpHost = creds.sshJumpHost ? String(creds.sshJumpHost) : undefined;
  const providerKey = await resolveProviderKeyPath();
  const sshArgs = buildSshArgs(providerKey, jumpHost, providerKey);
  const ip = containerHost.ipAddress;
  const remoteDir = `/opt/services/${service.id}`;

  await logger.info(`Uploading compose files to container host ${ip}...`);
  const composeB64 = Buffer.from(composeYaml).toString('base64');
  const envB64 = Buffer.from(envContent).toString('base64');

  await sshToHost(sshArgs, ip, `mkdir -p ${remoteDir}`);
  await sshToHost(
    sshArgs,
    ip,
    `echo '${composeB64}' | base64 -d > ${remoteDir}/podman-compose.yml && chmod 600 ${remoteDir}/podman-compose.yml`
  );
  await sshToHost(
    sshArgs,
    ip,
    `echo '${envB64}' | base64 -d > ${remoteDir}/.env && chmod 600 ${remoteDir}/.env`
  );

  await logger.info('Starting container with podman compose...');
  await sshToHost(sshArgs, ip, `cd ${remoteDir} && podman compose up -d`, { timeout: 120000 });

  await logger.info('Waiting for container health check...');
  const health = await waitForContainerHealth(sshArgs, ip, definition, logger, signal);
  if (!health.healthy) {
    throw new Error(`Container health check failed: ${health.reason}`);
  }

  const outputs: Record<string, unknown> = {
    container_host_ip: ip,
    container_host_id: containerHost.id,
    host_port: allocatedPort,
    container_dir: remoteDir,
    health,
  };

  await serviceRepository.update({
    where: { id: service.id },
    data: {
      containerHostId: containerHost.id,
      hostPort: allocatedPort,
      ipAddress: ip,
      outputs: outputs as object,
    },
  });

  await logger.info(`Container deployed on ${ip}:${allocatedPort}`);

  return { ipAddress: ip, hostPort: allocatedPort, outputs };
}

/**
 * Destroy a container-mode service on its host and free the allocated port.
 */
export async function destroyContainer(
  service: Service,
  containerHost: ContainerHost,
  provider: Provider,
  logger: JobLogger
): Promise<void> {
  const creds = provider.credentials as Record<string, unknown>;
  const jumpHost = creds.sshJumpHost ? String(creds.sshJumpHost) : undefined;
  const providerKey = await resolveProviderKeyPath();
  const sshArgs = buildSshArgs(providerKey, jumpHost, providerKey);
  const ip = containerHost.ipAddress;
  const remoteDir = `/opt/services/${service.id}`;

  await logger.info(`Stopping container on ${ip}...`);
  try {
    await sshToHost(sshArgs, ip, `cd ${remoteDir} && podman compose down`, { timeout: 60000 });
  } catch (err: any) {
    await logger.warn(`podman compose down failed (may be already stopped): ${err.message}`);
  }

  await logger.info('Removing remote compose directory...');
  try {
    await sshToHost(sshArgs, ip, `rm -rf ${remoteDir}`);
  } catch (err: any) {
    await logger.warn(`Failed to remove remote directory: ${err.message}`);
  }

  await logger.info('Freeing allocated container port...');
  await containerHostPortRepository.deleteMany({
    where: { containerHostId: containerHost.id, serviceId: service.id },
  });
}
