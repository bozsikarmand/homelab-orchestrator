import { logger } from '../../lib/logger.js';
import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs/promises';
import * as path from 'path';

export interface TerraformResult {
  success: boolean;
  exitCode: number;
  output: string;
  error?: string;
}

type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

interface LogEntry {
  timestamp: Date;
  level: LogLevel;
  message: string;
}

// Use a secure, non-world-readable directory for Terraform workspaces.
// /tmp/ is world-readable — tfstate files may contain sensitive data.
const rawWorkspaceDir =
  process.env.TF_WORKSPACE_DIR ||
  path.join(
    process.env.HOME || '/var/lib/homelab-orchestrator',
    '.homelab-orchestrator/tf-workspaces'
  );

const resolvedWorkspaceDir = path.resolve(rawWorkspaceDir);
if (resolvedWorkspaceDir === '/tmp' || resolvedWorkspaceDir.startsWith('/tmp/')) {
  throw new Error(
    'TF_WORKSPACE_DIR must not be under /tmp — tfstate files may contain secrets. ' +
      'Use a private directory such as ~/.homelab-orchestrator/tf-workspaces'
  );
}

const WORKSPACE_BASE = resolvedWorkspaceDir;

// PostgreSQL backend for remote Terraform state (F-P1-001).
// When set, each service workspace gets its own schema so concurrent operations
// on the same service are serialised by the backend.
const TF_BACKEND_PG_CONN_STR = process.env.TF_BACKEND_PG_CONN_STR || process.env.DATABASE_URL;

// The pg backend (lib/pq lineage) falls back to the standard PG* environment
// variables for connection parameters missing from conn_str. We therefore
// strip the userinfo from the persisted/passed conn_str and authenticate via
// PGUSER/PGPASSWORD in the child process environment instead — the password
// no longer lands in argv (visible in ps), in the logged command line, or in
// .terraform/terraform.tfstate of every service workspace (2026-09-25 audit:
// plaintext DB password at rest in every workspace).
function parsePgBackendConn(): {
  connStr: string;
  user?: string;
  password?: string;
} | null {
  if (!TF_BACKEND_PG_CONN_STR) return null;
  try {
    const u = new URL(TF_BACKEND_PG_CONN_STR);
    const query = u.search || '';
    return {
      connStr: `${u.protocol}//${u.host}${u.pathname}${query}`,
      user: u.username ? decodeURIComponent(u.username) : undefined,
      password: u.password ? decodeURIComponent(u.password) : undefined,
    };
  } catch {
    return { connStr: TF_BACKEND_PG_CONN_STR };
  }
}
const PG_BACKEND = parsePgBackendConn();

/**
 * Redact credentials from a command line before it is logged. The real args
 * passed to the process are never touched — only the human-readable log copy.
 * Covers pg conn_str URIs, any URI userinfo (user:pass@host) and common
 * password flags. 2026-09-24: the raw conn_str (with the DB password) was
 * printed into service deploy logs via `Running: tofu init …`.
 */
function sanitizeCommandForLog(executable: string, args: string[]): string {
  return `${executable} ${args.join(' ')}`
    .replace(/(:\/\/[^:@/\s]+:)[^@\s]+(@)/g, '$1***$2')
    .replace(/(--?[a-zA-Z-]*password[=\s]+)\S+/gi, '$1***')
    .replace(/(-var[\s=]+[\w-]*password[\w-]*=)\S+/gi, '$1***');
}

// Ensure workspace directory has restrictive permissions (owner-only)
import { mkdirSync, chmodSync, statSync } from 'fs';
try {
  mkdirSync(WORKSPACE_BASE, { recursive: true, mode: 0o700 });
  const stats = statSync(WORKSPACE_BASE);
  const mode = stats.mode & 0o777;
  if (mode & 0o077) {
    chmodSync(WORKSPACE_BASE, 0o700);
    logger.warn(
      `WARNING: Fixed permissions on ${WORKSPACE_BASE} (was ${mode.toString(8)}, now 700)`
    );
  }
} catch {
  // Will be created later if it doesn't exist
}

const SERVICES_DIR = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  '../../../../../packages/services'
);

const APPLICATIONS_DIR = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  '../../../../../packages/applications'
);

/**
 * Terraform/OpenTofu runner with streaming output.
 * Each instance manages a single workspace.
 *
 * Events:
 *  - 'log' (LogEntry) — each line of output
 *  - 'complete' (TerraformResult) — when a command finishes
 */
export class TerraformRunner extends EventEmitter {
  private process: ChildProcess | null = null;
  private output: string[] = [];
  private isRunning = false;

  private env: Record<string, string>;

  constructor(extraEnv: Record<string, string> = {}) {
    super();
    this.env = extraEnv;
  }

  // ---------------------------------------------------------------------------
  // Executable detection
  // ---------------------------------------------------------------------------

  static async getExecutable(): Promise<string> {
    const { exec } = await import('child_process');
    const { promisify } = await import('util');
    const execAsync = promisify(exec);

    try {
      await execAsync('tofu --version');
      return 'tofu';
    } catch {
      try {
        await execAsync('terraform --version');
        return 'terraform';
      } catch {
        throw new Error('Neither tofu nor terraform found in PATH');
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Workspace management
  // ---------------------------------------------------------------------------

  /**
   * Create an org-scoped workspace for a service deployment.
   * Copies .tf files from the service's terraform directory in the catalog.
   */
  async prepareWorkspace(orgId: string, serviceId: string, catalogSlug: string): Promise<string> {
    const workspacePath = path.join(WORKSPACE_BASE, orgId, serviceId);
    await fs.mkdir(workspacePath, { recursive: true, mode: 0o700 });

    // Copy terraform files from service definition (services or applications)
    let tfSourceDir = path.join(SERVICES_DIR, catalogSlug, 'terraform');
    try {
      await fs.access(tfSourceDir);
    } catch {
      // Not in services — try applications
      tfSourceDir = path.join(APPLICATIONS_DIR, catalogSlug, 'terraform');
    }

    try {
      await this.copyDirRecursive(tfSourceDir, workspacePath);
    } catch (err) {
      throw new Error(`Terraform source not found for service "${catalogSlug}": ${tfSourceDir}`);
    }

    // Copy shared infrastructure variable definitions (if present)
    const sharedDir = path.join(SERVICES_DIR, '_shared');
    try {
      const sharedFiles = await fs.readdir(sharedDir);
      for (const file of sharedFiles) {
        if (file.endsWith('.tf')) {
          // Only copy if the service doesn't already define the same file
          const destPath = path.join(workspacePath, file);
          try {
            await fs.access(destPath);
          } catch {
            await fs.copyFile(path.join(sharedDir, file), destPath);
          }
        }
      }
    } catch {
      /* _shared dir missing — skip */
    }

    // Resolve relative module sources to absolute paths (they break after copy to /tmp)
    await this.resolveModuleSources(workspacePath, tfSourceDir);

    return workspacePath;
  }

  /**
   * Resolve relative module source paths to absolute paths.
   * When .tf files are copied from packages/services/ to /tmp, relative paths
   * like "../../../../../homelab-core/..." no longer resolve correctly.
   */
  /**
   * Recursively copy terraform source files (tf, yaml, json, etc.) and subdirectories.
   */
  private async copyDirRecursive(srcDir: string, destDir: string): Promise<void> {
    const entries = await fs.readdir(srcDir, { withFileTypes: true });
    const validExts = ['.tf', '.tf.json', '.hcl', '.yaml', '.yml', '.tpl', '.json'];

    for (const entry of entries) {
      const srcPath = path.join(srcDir, entry.name);
      const destPath = path.join(destDir, entry.name);

      if (entry.isDirectory()) {
        // Skip hidden dirs and node_modules
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        await fs.mkdir(destPath, { recursive: true });
        await this.copyDirRecursive(srcPath, destPath);
      } else if (validExts.some((ext) => entry.name.endsWith(ext))) {
        await fs.copyFile(srcPath, destPath);
      }
    }
  }

  private async resolveModuleSources(workspacePath: string, sourceDir: string): Promise<void> {
    const files = await fs.readdir(workspacePath);
    for (const file of files) {
      if (!file.endsWith('.tf')) continue;
      const filePath = path.join(workspacePath, file);
      let content = await fs.readFile(filePath, 'utf-8');
      const updated = content.replace(
        /source\s*=\s*"(\.\.?\/[^"]+)"/g,
        (_, relPath) => `source = "${path.resolve(sourceDir, relPath)}"`
      );
      if (updated !== content) {
        await fs.writeFile(filePath, updated);
      }
    }
  }

  /**
   * Write a PostgreSQL backend configuration for remote state (F-P1-001).
   * Each service gets its own schema to isolate state and enable locking.
   * Skipped when TF_BACKEND_PG_CONN_STR/DATABASE_URL is not available.
   */
  async writeBackendConfig(workspacePath: string, stateSchema: string): Promise<void> {
    if (!TF_BACKEND_PG_CONN_STR) return;

    const backendTf = `terraform {
  backend "pg" {
    schema_name = "${stateSchema}"
  }
}
`;
    await fs.writeFile(path.join(workspacePath, 'backend.tf'), backendTf);
  }

  /**
   * Write terraform.tfvars.json to the workspace.
   *
   * Using JSON instead of hand-rolled HCL prevents HCL/YAML injection via
   * user-controlled string values (e.g. ${...} interpolation or shell
   * metacharacters). Terraform/OpenTofu loads *.tfvars.json files
   * automatically and treats JSON string values as literals.
   */
  async writeTfvars(workspacePath: string, vars: Record<string, unknown>): Promise<void> {
    await fs.writeFile(
      path.join(workspacePath, 'terraform.tfvars.json'),
      JSON.stringify(vars, null, 2)
    );
  }

  // ---------------------------------------------------------------------------
  // Core Terraform commands
  // ---------------------------------------------------------------------------

  async init(workspacePath: string): Promise<TerraformResult> {
    const args = ['init', '-no-color', '-upgrade'];
    if (PG_BACKEND) {
      args.push(`-backend-config=conn_str=${PG_BACKEND.connStr}`);
    }
    return this.run(args, workspacePath);
  }

  async plan(workspacePath: string): Promise<TerraformResult> {
    return this.run(['plan', '-no-color', '-input=false'], workspacePath);
  }

  async apply(workspacePath: string): Promise<TerraformResult> {
    return this.run(['apply', '-no-color', '-input=false', '-auto-approve'], workspacePath);
  }

  async destroy(workspacePath: string): Promise<TerraformResult> {
    return this.run(['destroy', '-no-color', '-input=false', '-auto-approve'], workspacePath);
  }

  async getOutput(workspacePath: string): Promise<Record<string, unknown>> {
    const result = await this.run(['output', '-json'], workspacePath);
    if (result.success) {
      try {
        return JSON.parse(result.output) as Record<string, unknown>;
      } catch {
        return {};
      }
    }
    return {};
  }

  // ---------------------------------------------------------------------------
  // Control
  // ---------------------------------------------------------------------------

  cancel(): void {
    if (this.process) {
      this.process.kill('SIGTERM');
      this.emit('log', {
        timestamp: new Date(),
        level: 'WARN',
        message: 'Operation cancelled',
      } satisfies LogEntry);
    }
  }

  get running(): boolean {
    return this.isRunning;
  }

  // ---------------------------------------------------------------------------
  // Internal runner
  // ---------------------------------------------------------------------------

  private async run(args: string[], workspacePath: string): Promise<TerraformResult> {
    if (this.isRunning) {
      throw new Error('Another terraform operation is already running');
    }

    const executable = await TerraformRunner.getExecutable();
    this.isRunning = true;
    this.output = [];

    return new Promise((resolve) => {
      this.emit('log', {
        timestamp: new Date(),
        level: 'INFO',
        message: `Running: ${sanitizeCommandForLog(executable, args)}`,
      } satisfies LogEntry);

      this.process = spawn(executable, args, {
        cwd: workspacePath,
        env: {
          ...process.env,
          ...(PG_BACKEND?.user ? { PGUSER: PG_BACKEND.user } : {}),
          ...(PG_BACKEND?.password ? { PGPASSWORD: PG_BACKEND.password } : {}),
          ...this.env,
        },
      });

      this.process.stdout?.on('data', (data: Buffer) => {
        const text = data.toString();
        this.output.push(text);
        this.parseAndEmitLogs(text);
      });

      this.process.stderr?.on('data', (data: Buffer) => {
        const text = data.toString();
        this.output.push(text);
        this.emit('log', {
          timestamp: new Date(),
          level: 'ERROR',
          message: text,
        } satisfies LogEntry);
      });

      this.process.on('close', (code) => {
        this.isRunning = false;
        this.process = null;

        const result: TerraformResult = {
          success: code === 0,
          exitCode: code ?? 1,
          output: this.output.join(''),
        };
        if (code !== 0) result.error = `Process exited with code ${code}`;

        this.emit('complete', result);
        resolve(result);
      });

      this.process.on('error', (err) => {
        this.isRunning = false;
        this.process = null;

        const result: TerraformResult = {
          success: false,
          exitCode: 1,
          output: this.output.join(''),
          error: err.message,
        };

        this.emit('complete', result);
        resolve(result);
      });
    });
  }

  private parseAndEmitLogs(text: string): void {
    const lines = text.split('\n').filter((l) => l.trim());

    for (const line of lines) {
      let level: LogLevel = 'INFO';

      if (line.includes('Error:') || line.includes('error:')) {
        level = 'ERROR';
      } else if (line.includes('Warning:') || line.includes('warning:')) {
        level = 'WARN';
      } else if (line.includes('Plan:') || line.includes('Apply complete')) {
        level = 'INFO';
      } else if (line.startsWith('  ') || line.includes('->')) {
        level = 'DEBUG';
      }

      this.emit('log', { timestamp: new Date(), level, message: line } satisfies LogEntry);
    }
  }
}
