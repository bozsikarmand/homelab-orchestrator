/**
 * Shared helpers for APEX service runtime operations.
 *
 * Resolves APEX VM targets (DB + Web) from service outputs, builds SSH args,
 * and provides thin wrappers around sshExec/scp. Handles the fact that APEX
 * services today may have `ipAddress = null` because outputs use custom names
 * (`db_vm_ip` / `web_vm_ip`).
 */

import { serviceRepository } from '../../repositories/service.js';
import * as fs from 'fs/promises';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { Service } from '../../generated/prisma/client.js';
import { buildSshArgs, resolveProviderKeyPath, sshExec } from '../deploy/ssh.js';

const execFileAsync = promisify(execFile);

const RUNTIME_SCRIPT_DIR = '/app/packages/services/apex/scripts/runtime';

export interface ApexTargets {
  dbIp: string;
  webIp: string;
  isSingle: boolean;
  jumpHost?: string;
  sshArgs: string[];
  scpArgs: string[];
}

interface TerraformOutputValue {
  value: unknown;
  type: unknown;
}

export function unwrapOutput<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object' && 'value' in raw) {
    return (raw as TerraformOutputValue).value as T;
  }
  return raw as T;
}

/**
 * Resolve the APEX PDB name for a service. 23ai/26ai install APEX into
 * FREEPDB1; XE-based versions (19c/21c) use XEPDB1. An explicit
 * config.pdb_name always wins.
 */
export function getApexPdbName(service: Service): string {
  const config = (service.config as Record<string, unknown>) || {};
  if (typeof config.pdb_name === 'string' && config.pdb_name) return config.pdb_name;
  const version = String(config.oracle_version || '26ai');
  return ['19c', '21c'].includes(version) ? 'XEPDB1' : 'FREEPDB1';
}

/**
 * Resolve the DB and Web VM IPs for an APEX service.
 * Falls back to service.ipAddress when outputs are missing.
 */
export async function resolveApexTargets(service: Service): Promise<ApexTargets> {
  const outputs = (service.outputs as Record<string, unknown>) || {};
  const config = (service.config as Record<string, unknown>) || {};

  const dbIpRaw = unwrapOutput<string>(outputs.db_vm_ip);
  const webIpRaw = unwrapOutput<string>(outputs.web_vm_ip);
  const isSingle = config.deployment_mode === 'single';

  let dbIp = dbIpRaw;
  let webIp = webIpRaw;

  if (isSingle && dbIp) {
    webIp = dbIp;
  }

  // Backfill from service.ipAddress when possible (web VM is the public face).
  if (!webIp && service.ipAddress) {
    webIp = service.ipAddress;
  }
  if (!dbIp && webIp) {
    dbIp = webIp;
  }

  if (!dbIp || !webIp) {
    throw new Error(`Unable to resolve APEX VM IPs for service ${service.id}`);
  }

  // Lazy backfill: if service.ipAddress is null, persist the web VM IP.
  if (!service.ipAddress && webIp) {
    await serviceRepository.update({
      where: { id: service.id },
      data: { ipAddress: webIp },
    });
  }

  const providerKey = await resolveProviderKeyPath();
  const sshArgs = buildSshArgs(providerKey, undefined, providerKey);
  const scpArgs = [...sshArgs];

  return {
    dbIp: dbIp.includes('/') ? dbIp.split('/')[0] : dbIp,
    webIp: webIp.includes('/') ? webIp.split('/')[0] : webIp,
    isSingle,
    sshArgs,
    scpArgs,
  };
}

/**
 * Run a command on the APEX DB VM.
 */
export async function runOnDb(
  targets: ApexTargets,
  command: string,
  options?: { timeout?: number }
): Promise<{ stdout: string; stderr: string }> {
  return sshExec(targets.sshArgs, `deploy@${targets.dbIp}`, command, options);
}

/**
 * Run a command on the APEX Web VM.
 */
export async function runOnWeb(
  targets: ApexTargets,
  command: string,
  options?: { timeout?: number }
): Promise<{ stdout: string; stderr: string }> {
  return sshExec(targets.sshArgs, `deploy@${targets.webIp}`, command, options);
}

/**
 * Copy a local file to the DB VM via scp.
 */
export async function scpToDb(
  targets: ApexTargets,
  localPath: string,
  remotePath: string
): Promise<void> {
  await execFileAsync(
    'scp',
    [...targets.scpArgs, localPath, `deploy@${targets.dbIp}:${remotePath}`],
    {
      timeout: 60000,
    }
  );
}

/**
 * Copy a local file to the Web VM via scp.
 */
export async function scpToWeb(
  targets: ApexTargets,
  localPath: string,
  remotePath: string
): Promise<void> {
  await execFileAsync(
    'scp',
    [...targets.scpArgs, localPath, `deploy@${targets.webIp}:${remotePath}`],
    {
      timeout: 60000,
    }
  );
}

/**
 * Resolve the absolute path of a runtime script inside the api container.
 * Runtime scripts live under packages/services/apex/scripts/runtime/ and are
 * bind-mounted into the container, so they are available without an image
 * rebuild.
 */
export function stageRuntimeScript(name: string): string {
  return path.join(RUNTIME_SCRIPT_DIR, name);
}

/**
 * Ensure a runtime script is present on the target VM at the requested path.
 * Copies from the staged runtime directory via scp and marks executable.
 */
export async function uploadRuntimeScript(
  targets: ApexTargets,
  scriptName: string,
  remotePath: string,
  vm: 'db' | 'web' = 'db'
): Promise<void> {
  const localPath = stageRuntimeScript(scriptName);
  if (vm === 'db') {
    await scpToDb(targets, localPath, remotePath);
    await runOnDb(targets, `chmod +x ${remotePath}`);
  } else {
    await scpToWeb(targets, localPath, remotePath);
    await runOnWeb(targets, `chmod +x ${remotePath}`);
  }
}

/**
 * One-time backfill: set service.ipAddress from the web_vm_ip output for
 * APEX services deployed before the deploy engine learned the web_vm_ip
 * fallback. Idempotent — only touches rows where ipAddress is NULL.
 * (resolveApexTargets also backfills lazily, but only when a runtime
 * operation happens to run for that service.)
 */
export async function backfillApexIpAddresses(): Promise<number> {
  const services = await serviceRepository.findMany({
    where: { catalogSlug: 'apex', ipAddress: null },
  });

  let updated = 0;
  for (const service of services) {
    const outputs = (service.outputs as Record<string, unknown>) || {};
    const webIpRaw = unwrapOutput<string>(outputs.web_vm_ip);
    const webIp = webIpRaw?.includes('/') ? webIpRaw.split('/')[0] : webIpRaw;
    if (!webIp) continue;

    await serviceRepository.update({
      where: { id: service.id },
      data: { ipAddress: webIp },
    });
    updated++;
  }
  return updated;
}
