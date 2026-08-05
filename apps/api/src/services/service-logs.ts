/**
 * Generic per-service log access.
 *
 * Lists log targets on a service's VM (docker containers + running systemd
 * units) and tails them over SSH. Used by the service-detail Logs tab for
 * non-APEX services (APEX has its own aggregated pipeline in apex/logs.ts).
 */

import { prisma } from '../lib/prisma.js';
import { buildSshArgs, resolveProviderKeyPath, sshExec } from './deploy/ssh.js';

export interface LogTarget {
  source: 'docker' | 'journald';
  name: string;
}

// Units that are never interesting as log targets
const UNIT_DENYLIST = /^(systemd-|dbus|sshd|cron|NetworkManager|networkd|getty|qemu-guest|cloud-|chrony|rsyslog|unattended-|packagekit|polkit|wpa_|user@|session-)/;

// Shell-safe target names only (defense against command injection via SSH)
const TARGET_PATTERN = /^[a-zA-Z0-9_.:@-]+$/;

async function loadService(serviceId: string) {
  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    include: { server: { include: { provider: true } } },
  });
  if (!service) throw new Error('Service not found');
  if (!service.ipAddress) throw new Error('Service has no IP address');
  return service;
}

async function buildServiceSshArgs(service: { server?: { provider?: { credentials: unknown } | null } | null }): Promise<string[]> {
  const keyPath = await resolveProviderKeyPath();
  const creds = (service.server?.provider?.credentials ?? {}) as Record<string, unknown>;
  const jumpHost = creds.sshJumpHost as string | undefined;
  return buildSshArgs(keyPath, jumpHost, keyPath);
}

/**
 * Run a command on a service's VM via SSH (deploy@<service-ip>).
 * Shared by the log viewer and the scheduled-task runner.
 */
export async function sshExecOnService(
  serviceId: string,
  command: string,
  options?: { timeout?: number },
): Promise<{ stdout: string; stderr: string }> {
  const service = await loadService(serviceId);
  const sshArgs = await buildServiceSshArgs(service);
  return sshExec(sshArgs, `deploy@${service.ipAddress}`, command, options);
}

/**
 * List available log targets on the service VM.
 */
export async function listLogTargets(serviceId: string): Promise<LogTarget[]> {
  const service = await loadService(serviceId);
  const sshArgs = await buildServiceSshArgs(service);
  const host = `deploy@${service.ipAddress}`;
  const targets: LogTarget[] = [];

  // Docker containers (when docker is present on the VM)
  const docker = await sshExec(
    sshArgs,
    host,
    `command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' 2>/dev/null || true`,
    { timeout: 15000 },
  );
  for (const name of docker.stdout.split('\n').map((l) => l.trim()).filter(Boolean)) {
    targets.push({ source: 'docker', name });
  }

  // Running systemd units (minus system noise)
  const units = await sshExec(
    sshArgs,
    host,
    `systemctl list-units --type=service --state=running --no-legend --no-pager 2>/dev/null | awk '{print $1}' || true`,
    { timeout: 15000 },
  );
  for (const name of units.stdout.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const unit = name.endsWith('.service') ? name.slice(0, -'.service'.length) : name;
    if (!UNIT_DENYLIST.test(unit)) {
      targets.push({ source: 'journald', name: unit });
    }
  }

  return targets;
}

/**
 * Tail logs from a docker container or a systemd unit on the service VM.
 */
export async function getServiceLogs(
  serviceId: string,
  opts: { source: 'docker' | 'journald'; target: string; lines: number },
): Promise<string[]> {
  if (!TARGET_PATTERN.test(opts.target)) {
    throw new Error('Invalid log target name');
  }

  const service = await loadService(serviceId);
  const sshArgs = await buildServiceSshArgs(service);

  const cmd = opts.source === 'docker'
    ? `docker logs --tail ${opts.lines} ${opts.target} 2>&1`
    : `journalctl -u ${opts.target} -n ${opts.lines} --no-pager 2>&1`;

  const res = await sshExec(sshArgs, `deploy@${service.ipAddress}`, cmd, { timeout: 30000 });
  return res.stdout.split('\n').filter((l) => l.trim().length > 0);
}
