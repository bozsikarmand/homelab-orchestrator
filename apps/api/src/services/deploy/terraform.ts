/**
 * Terraform configuration builders for deploy engine.
 * Handles provider.tf generation, environment variables, and tfvars construction.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { randomBytes } from 'crypto';
import type { Provider } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import { SERVICES_DIR } from '../catalog.js';
import { readFile } from 'fs/promises';
import { join } from 'path';
import type { EphemeralKeyPair } from '../ssh-keygen.js';
import { inferGateway } from './utils.js';
import { getConfigService } from '../config.js';

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Input validation helpers for Terraform variables (F-P2c-001 defence)
// ---------------------------------------------------------------------------

const IP_CIDR_RE =
  /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)(?:\/(?:[0-9]|[1-2][0-9]|3[0-2]))?$/;
const HOSTNAME_RE =
  /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const POSIX_USERNAME_RE = /^[a-z_]([a-z0-9_-]{0,31})$/;

function validateIpCidr(value: unknown, field: string): string {
  const s = String(value).trim();
  if (s === 'dhcp') return s;
  if (!IP_CIDR_RE.test(s)) {
    throw new Error(`Invalid IP/CIDR value for ${field}: ${s}`);
  }
  return s;
}

function validateHostname(value: unknown, field: string): string {
  const s = String(value).trim();
  if (!HOSTNAME_RE.test(s) || s.length > 253) {
    throw new Error(`Invalid hostname value for ${field}: ${s}`);
  }
  return s;
}

function validatePosixUsername(value: unknown, field: string): string {
  const s = String(value).trim();
  if (!POSIX_USERNAME_RE.test(s)) {
    throw new Error(`Invalid POSIX username value for ${field}: ${s}`);
  }
  return s;
}

function validateVmId(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 999999999) {
    throw new Error(`Invalid VM ID: ${value}`);
  }
  return n;
}

let cachedOrchestratorPubKey: string | null | undefined;

/**
 * Derive the public key from the orchestrator's mounted SSH private key
 * (SSH_KEY_PATH). Cached after first call. Returns null if no key is mounted
 * or ssh-keygen fails — callers should treat this as best-effort.
 */
async function getOrchestratorPublicKey(): Promise<string | null> {
  if (cachedOrchestratorPubKey !== undefined) return cachedOrchestratorPubKey;
  const sshKeyPath = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
  try {
    await fs.access(sshKeyPath);
    const { stdout } = await execFileAsync('ssh-keygen', ['-y', '-f', sshKeyPath]);
    const pub = stdout.trim();
    cachedOrchestratorPubKey = pub ? `${pub} orchestrator-backup` : null;
  } catch {
    cachedOrchestratorPubKey = null;
  }
  return cachedOrchestratorPubKey;
}

/**
 * Write a provider.tf file to the workspace for Proxmox SSH access.
 * The bpg/proxmox provider needs SSH to upload cloud-init files to the node.
 */
export async function writeProviderConfig(
  workspacePath: string,
  provider: Provider
): Promise<void> {
  if (provider.type !== 'PROXMOX') return;

  const creds = provider.credentials as Record<string, unknown>;

  // Write SSH private key to file if provided in credentials (fallback for non-containerized)
  if (creds.sshPrivateKey) {
    const sshKeyPath = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
    const mountedKeyExists = await fs
      .access(sshKeyPath)
      .then(() => true)
      .catch(() => false);
    if (!mountedKeyExists) {
      const keyPath = path.join(workspacePath, '.proxmox-ssh-key');
      const keyContent = String(creds.sshPrivateKey).trimEnd() + '\n';
      await fs.writeFile(keyPath, keyContent, { mode: 0o600 });
    }
  }

  const nodeName = String(creds.node || 'pve');
  const endpoint = String(creds.endpoint || '');
  const sshHost = endpoint.replace(/^https?:\/\//, '').replace(/:\d+$/, '');

  const providerTf = [
    'terraform {',
    '  required_providers {',
    '    proxmox = {',
    '      source  = "bpg/proxmox"',
    '      version = ">= 0.70.0"',
    '    }',
    '  }',
    '}',
    '',
    'provider "proxmox" {',
    '  ssh {',
    '    username    = "root"',
    `    private_key = file("${process.env.SSH_KEY_PATH || '/run/secrets/ssh_key'}")`,
    '    agent       = false',
    '    node {',
    `      name    = "${nodeName}"`,
    `      address = "${sshHost}"`,
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');

  await fs.writeFile(path.join(workspacePath, 'provider.tf'), providerTf);
}

/**
 * Build provider-specific environment variables for Terraform.
 */
export function buildTfEnv(provider: Provider): Record<string, string> {
  const creds = provider.credentials as Record<string, unknown>;
  const env: Record<string, string> = {};

  switch (provider.type) {
    case 'PROXMOX': {
      if (creds.endpoint) env.PROXMOX_VE_ENDPOINT = String(creds.endpoint);

      if (creds.tokenId && creds.tokenSecret) {
        env.PROXMOX_VE_API_TOKEN = `${creds.tokenId}=${creds.tokenSecret}`;
      } else if (creds.apiToken) {
        env.PROXMOX_VE_API_TOKEN = String(creds.apiToken);
      }

      if (creds.sshUsername) env.PROXMOX_VE_SSH_USERNAME = String(creds.sshUsername);
      if (creds.sshPrivateKey) env.PROXMOX_VE_SSH_PRIVATE_KEY = String(creds.sshPrivateKey);
      env.PROXMOX_VE_SSH_AGENT = 'false';

      if (creds.insecureTls) env.PROXMOX_VE_INSECURE = '1';
      break;
    }

    case 'HETZNER':
      if (creds.apiToken) env.HCLOUD_TOKEN = String(creds.apiToken);
      break;

    case 'AWS':
      if (creds.accessKeyId) env.AWS_ACCESS_KEY_ID = String(creds.accessKeyId);
      if (creds.secretAccessKey) env.AWS_SECRET_ACCESS_KEY = String(creds.secretAccessKey);
      if (creds.region) env.AWS_DEFAULT_REGION = String(creds.region);
      break;
  }

  return env;
}

/**
 * Build terraform variables from service config + definition mapping.
 */
export async function buildTfVars(
  definition: ServiceDefinition,
  config: Record<string, unknown>,
  provider: Provider,
  ephemeralKeys: Map<string, EphemeralKeyPair>,
  orgSettings: Record<string, unknown> = {},
  serviceSlug?: string
): Promise<Record<string, unknown>> {
  const vars: Record<string, unknown> = {};
  const creds = provider.credentials as Record<string, unknown>;

  // Auto-generate passwords for variables with generate: true that weren't provided
  const effectiveConfig = { ...config };
  for (const variable of definition.variables ?? []) {
    if (variable.generate && !effectiveConfig[variable.name]) {
      if (variable.showWhen) {
        const conditionValue = effectiveConfig[variable.showWhen.field];
        const expected = variable.showWhen.value;
        const matches = Array.isArray(expected)
          ? expected.includes(conditionValue as string | boolean)
          : conditionValue === expected;
        if (!matches) {
          continue;
        }
      }
      const len = variable.generateLength || 24;
      effectiveConfig[variable.name] = randomBytes(Math.ceil((len * 3) / 4))
        .toString('base64url')
        .substring(0, len);
    }
  }

  // Generic container-service support: pass service slug and compose/env payloads
  if (serviceSlug) {
    vars['service_name'] = serviceSlug;

    const composePath = join(SERVICES_DIR, serviceSlug, 'compose.yaml');
    try {
      const composeYaml = await readFile(composePath, 'utf-8');
      vars['compose_yaml_base64'] = Buffer.from(composeYaml).toString('base64');
    } catch {
      // No compose.yaml — not a generic container service
    }

    const envLines: string[] = [];
    for (const variable of definition.variables ?? []) {
      const value = effectiveConfig[variable.name];
      if (value !== undefined && value !== '') {
        envLines.push(`${variable.name}=${String(value)}`);
      }
    }
    if (envLines.length > 0) {
      vars['environment_base64'] = Buffer.from(envLines.join('\n') + '\n').toString('base64');
    }
  }

  // Map user config to terraform variables using the definition's variable mapping
  if (definition.terraform?.variableMapping) {
    for (const [configKey, tfVar] of Object.entries(definition.terraform.variableMapping)) {
      if (effectiveConfig[configKey] !== undefined) {
        vars[tfVar as string] = effectiveConfig[configKey];
      }
    }
  }

  // Pass config values that match terraform variable names directly.
  // Skip password-type fields that aren't in the variableMapping — those are
  // user-provided secrets (like gemini_api_key) that go to OpenBao, not to
  // terraform. Without this exclusion they end up as undeclared tfvars and
  // cause a noisy "Value for undeclared variable" warning in the job log.
  const mappedKeys = new Set(Object.keys(definition.terraform?.variableMapping ?? {}));
  const internalKeys = new Set(['vm_id', 'ip_address', 'gateway', 'subnet']);
  for (const variable of definition.variables ?? []) {
    const tfName = variable.name;
    if (variable.type === 'password' && !mappedKeys.has(tfName)) continue;
    if (
      effectiveConfig[tfName] !== undefined &&
      !(tfName in vars) &&
      !mappedKeys.has(tfName) &&
      !internalKeys.has(tfName)
    ) {
      vars[tfName] = effectiveConfig[tfName];
    }
  }

  // Resolve gateway: explicit config > org default > infer from IP
  const defaultSubnet = orgSettings.subnetMask || '/24';
  const resolveGateway = (ip?: unknown) => {
    if (config.gateway) return String(config.gateway);
    if (orgSettings.defaultGateway) return orgSettings.defaultGateway;
    if (ip) return inferGateway(String(ip));
    return '';
  };

  // Inject standard infrastructure variables
  const hasOwnIpVars = (definition.variables ?? []).some((v) => v.name.includes('ip_address'));
  if (!hasOwnIpVars) {
    if (config.vm_id !== undefined) vars['vm_id'] = Number(config.vm_id);
    if (config.ip_address) {
      let ip = String(config.ip_address);
      if (!ip.includes('/')) {
        const subnet = String(config.subnet || defaultSubnet);
        ip += subnet.startsWith('/') ? subnet : `/${subnet}`;
      }
      vars['ip_address'] = ip;
    }
    const gw = resolveGateway(config.ip_address);
    if (gw) vars['gateway'] = gw;
  }

  // Inject domain from org settings
  if (orgSettings.domain && !vars['domain']) {
    vars['domain'] = orgSettings.domain;
  }

  // Single-VM mode
  if (effectiveConfig.deployment_mode === 'single') {
    vars['deployment_mode'] = 'single';
    if (config.ip_address) {
      let ip = String(config.ip_address);
      if (!ip.includes('/')) ip += defaultSubnet;
      vars['db_ip_address'] = ip;
      vars['web_ip_address'] = ip;
    }
    if (config.vm_id !== undefined) {
      vars['db_vm_id'] = Number(config.vm_id);
    }
    const gw = resolveGateway(config.ip_address);
    if (gw) vars['gateway'] = gw;
  }

  // Multi-VM mode for services that declare their own ip_address vars
  // (APEX is the canonical example: db_ip_address + web_ip_address). The
  // earlier !hasOwnIpVars block doesn't fire here, and the single-mode
  // block above doesn't fire either, so without this third resolution
  // the gateway never lands in vars unless the operator types it into
  // the form. Multi-VM cloud-inits need it just as much as single-VM
  // ones — e.g. APEX' DB cloud-init opens SSH only for the gateway IP
  // because that's the bastion's effective source on a routed subnet.
  if (hasOwnIpVars && !vars['gateway']) {
    // Use whichever IP we have on hand to infer the subnet — they're
    // almost always on the same /24 in a homelab, and resolveGateway
    // prefers explicit config / org default first anyway.
    const sampleIp = effectiveConfig.db_ip_address || effectiveConfig.web_ip_address;
    const gw = resolveGateway(sampleIp);
    if (gw) vars['gateway'] = gw;
  }

  // Auto-append subnet to IP address variables missing CIDR notation
  for (const key of Object.keys(vars)) {
    if (key.includes('ip_address') && typeof vars[key] === 'string') {
      const ip = vars[key] as string;
      if (ip && !ip.includes('/')) {
        vars[key] = ip + defaultSubnet;
      }
    }
  }

  // Inject ephemeral SSH key pair(s)
  const providerSshKeys: string[] = [];
  if (creds.sshPublicKey) providerSshKeys.push(String(creds.sshPublicKey));
  if (config._globalSshKey) providerSshKeys.push(String(config._globalSshKey));

  // Persistent backup key: the orchestrator's own SSH key public part is added
  // to every VM so post-deploy operations (backups, ad-hoc maintenance) can SSH
  // in long after the ephemeral deploy key has been cleaned up.
  const persistentPubKey = await getOrchestratorPublicKey();
  if (persistentPubKey) providerSshKeys.push(persistentPubKey);

  if (ephemeralKeys.has('')) {
    const key = ephemeralKeys.get('')!;
    const extraKeys = config.ssh_public_key ? [String(config.ssh_public_key)] : [];
    vars['ssh_public_keys'] = [key.publicKey, ...providerSshKeys, ...extraKeys];
    vars['ssh_private_key_path'] = key.privateKeyPath;
  } else {
    const globalUserKey = config.ssh_public_key ? [String(config.ssh_public_key)] : [];
    for (const [prefix, key] of ephemeralKeys) {
      const perVmKey = config[`${prefix}_ssh_public_key`]
        ? [String(config[`${prefix}_ssh_public_key`])]
        : [];
      vars[`${prefix}_ssh_public_keys`] = [
        key.publicKey,
        ...providerSshKeys,
        ...perVmKey,
        ...globalUserKey,
      ];
      vars[`${prefix}_ssh_private_key_path`] = key.privateKeyPath;
    }
  }

  // Inject provider-specific infrastructure variables
  switch (provider.type) {
    case 'PROXMOX': {
      if (creds.defaultNode) vars['proxmox_node'] = creds.defaultNode;
      if (config.storage_pool) vars['storage_pool'] = String(config.storage_pool);

      if (creds.sshJumpHost) {
        const jumpHost = String(creds.sshJumpHost);
        // user@host or host; reject shell metacharacters.
        if (!/^[a-zA-Z0-9._-]+(@[a-zA-Z0-9.-]+)?$/.test(jumpHost)) {
          throw new Error(`Invalid sshJumpHost format: ${jumpHost}`);
        }
        const atIdx = jumpHost.indexOf('@');
        if (atIdx !== -1) {
          vars['ssh_bastion_user'] = jumpHost.substring(0, atIdx);
          vars['ssh_jump_host'] = jumpHost.substring(atIdx + 1);
        } else {
          vars['ssh_jump_host'] = jumpHost;
        }
      }
      break;
    }
  }

  // Inject orchestrator API URL for services that need it (e.g. Traefik HTTP provider).
  // ORCHESTRATOR_API_URL is the internal address Traefik uses to fetch its config.
  // ORCHESTRATOR_PUBLIC_URL is the public address used for OAuth callbacks (Keycloak).
  // If only the internal one is set, fall back to it for OAuth too.
  const internalUrl = (process.env.ORCHESTRATOR_API_URL || '').replace(/\/api\/?$/, '');
  if (internalUrl && !vars['orchestrator_api_url']) {
    vars['orchestrator_api_url'] = `${internalUrl}/api`;
  }
  const publicUrl = (process.env.ORCHESTRATOR_PUBLIC_URL || internalUrl).replace(/\/api\/?$/, '');
  if (publicUrl && !vars['orchestrator_public_url']) {
    vars['orchestrator_public_url'] = `${publicUrl}/api`;
  }

  // Inject central SMTP config for APEX DB provisioning
  // (reads from SystemConfig at runtime, falls back to env vars)
  const configService = getConfigService();
  const smtpHost = (await configService.getConfig<string>('smtp.host')) || process.env.SMTP_HOST;
  if (smtpHost) {
    vars['smtp_host'] = smtpHost;
    const smtpPort = (await configService.getConfig<string>('smtp.port')) || process.env.SMTP_PORT;
    if (smtpPort) vars['smtp_port'] = smtpPort;
    const smtpUser = (await configService.getConfig<string>('smtp.user')) || process.env.SMTP_USER;
    if (smtpUser) vars['smtp_user'] = smtpUser;
    const smtpPass = (await configService.getConfig<string>('smtp.pass')) || process.env.SMTP_PASS;
    if (smtpPass) vars['smtp_pass'] = smtpPass;
    const smtpFrom = (await configService.getConfig<string>('smtp.from')) || process.env.SMTP_FROM;
    if (smtpFrom) vars['smtp_from'] = smtpFrom;
  }

  // Validate Terraform variables that are security-sensitive or reach shell/HCL.
  // This is the orchestrator-side defence for F-P2c-001.
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value !== 'string') continue;
    const lower = key.toLowerCase();
    if (lower === 'ip_address' || lower.endsWith('_ip_address') || lower.endsWith('_ipaddress')) {
      vars[key] = validateIpCidr(value, key);
    } else if (lower === 'gateway' || lower.endsWith('_gateway')) {
      vars[key] = validateIpCidr(value, key);
    } else if (
      lower === 'hostname' ||
      lower.endsWith('_hostname') ||
      lower === 'domain' ||
      lower.endsWith('_domain')
    ) {
      vars[key] = validateHostname(value, key);
    } else if (
      lower === 'ssh_user' ||
      lower === 'cloud_init_user' ||
      lower === 'ssh_bastion_user' ||
      lower.endsWith('_ssh_user') ||
      lower.endsWith('_bastion_user')
    ) {
      vars[key] = validatePosixUsername(value, key);
    } else if (
      lower === 'ssh_jump_host' ||
      lower === 'ssh_bastion_host' ||
      lower.endsWith('_jump_host')
    ) {
      // Allow IP or hostname for jump host
      try {
        validateIpCidr(value, key);
      } catch {
        vars[key] = validateHostname(value, key);
      }
    }
  }

  // vm_id fields must be integers
  for (const key of Object.keys(vars)) {
    const lower = key.toLowerCase();
    if ((lower === 'vm_id' || lower.endsWith('_vm_id')) && vars[key] !== undefined) {
      vars[key] = validateVmId(vars[key]);
    }
  }

  return vars;
}
