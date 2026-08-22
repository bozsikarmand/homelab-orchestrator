import { backupRepository } from '../repositories/backup.js';
import { backupScheduleRepository } from '../repositories/backupSchedule.js';
import { providerRepository } from '../repositories/provider.js';
import { serviceRepository } from '../repositories/service.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { readdir, stat, unlink } from 'fs/promises';
import { createProvider } from '../providers/registry.js';
import { JobLogger } from '../jobs/log.js';
import type { BackupType } from '../generated/prisma/client.js';
import {
  resolveApexTargets,
  runOnDb,
  scpToDb,
  uploadRuntimeScript,
  getApexPdbName,
} from './apex/common.js';

const execFileAsync = promisify(execFile);

const TF_WORKSPACE_DIR =
  process.env.TF_WORKSPACE_DIR ||
  path.join(
    process.env.HOME || '/var/lib/homelab-orchestrator',
    '.homelab-orchestrator/tf-workspaces'
  );

const RESTIC_REPO = process.env.RESTIC_REPOSITORY || '/data/backups/restic';

function getResticPassword(): string {
  const password = process.env.RESTIC_PASSWORD;
  if (!password) {
    throw new Error(
      'RESTIC_PASSWORD environment variable is required. ' +
        'Provide it via Docker secret at /run/secrets/restic_password or via the SecretsBackend loader.'
    );
  }
  return password;
}

interface BackupResult {
  snapshotId: string;
  storagePath: string;
  sizeBytes: bigint;
}

/**
 * Run a restic command with the configured repo and password.
 */
async function restic(
  args: string[],
  opts?: { timeout?: number; env?: Record<string, string> }
): Promise<string> {
  const env = {
    ...process.env,
    RESTIC_REPOSITORY: RESTIC_REPO,
    RESTIC_PASSWORD: getResticPassword(),
    ...opts?.env,
  };

  const { stdout } = await execFileAsync('restic', args, {
    timeout: opts?.timeout || 300000,
    env,
  });
  return stdout;
}

/**
 * Ensure the restic repository is initialized and accessible.
 *
 * Tries `restic snapshots` first — if it works, the repo is fine. If it
 * fails, distinguishes between "repo doesn't exist" (→ init) and "repo
 * exists but password is wrong / corruption" (→ throw a clear error
 * instead of naively retrying init which would fail with a confusing
 * "config file already exists" and mask the real problem).
 */
async function ensureRepo(): Promise<void> {
  try {
    await restic(['snapshots', '--json', '--latest', '1']);
  } catch (err: any) {
    const msg = (err.stderr || err.message || '').toString();

    // If the repo literally doesn't exist yet, init it
    if (msg.includes('Is there a repository at') || msg.includes('unable to open config')) {
      await restic(['init']);
      return;
    }

    // Password mismatch / corruption — don't mask it with a useless init attempt
    if (msg.includes('ciphertext verification failed') || msg.includes('wrong password')) {
      throw new Error(
        'Restic repository exists but the password is wrong (RESTIC_PASSWORD ' +
          'does not match the password used when the repo was created). Either restore the original ' +
          'password, or delete /data/backups/restic and let the next backup run re-initialize it.'
      );
    }

    // Unknown error — surface it
    throw new Error(`Restic repository check failed: ${msg.slice(0, 300)}`);
  }
}

export class BackupService {
  /**
   * PostgreSQL database dump via pg_dump → restic backup.
   * Restic handles encryption and deduplication.
   */
  async backupPostgres(logger: JobLogger): Promise<BackupResult> {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) throw new Error('DATABASE_URL not configured');

    await ensureRepo();

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const tmpDir = path.join(os.tmpdir(), `pg-backup-${timestamp}`);
    const dumpFile = path.join(tmpDir, 'orchestrator.dump');

    try {
      await fs.mkdir(tmpDir, { recursive: true });

      await logger.info('Running pg_dump...');
      await execFileAsync('pg_dump', [dbUrl, '-Fc', '-f', dumpFile], { timeout: 120000 });

      const stat = await fs.stat(dumpFile);

      await logger.info('Backing up to restic repository...');
      const output = await restic([
        'backup',
        tmpDir,
        '--tag',
        'postgres',
        '--tag',
        `ts:${timestamp}`,
        '--json',
      ]);

      const snapshotId = extractSnapshotId(output);

      return {
        snapshotId,
        storagePath: `restic:${snapshotId}`,
        sizeBytes: BigInt(stat.size),
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  /**
   * PostgreSQL PITR base backup via pg_basebackup → restic.
   *
   * Requires the orchestrator Postgres container to run with archive_mode=on
   * and a mounted /wal-archive volume (see docker-compose.yml). The resulting
   * base backup + archived WAL segments allow point-in-time recovery up to the
   * moment the WAL stream was last archived. Recovery runbook:
   * docs/operations/pitr.md
   */
  async backupPostgresBasebackup(logger: JobLogger): Promise<BackupResult> {
    const pgHost = process.env.POSTGRES_HOST || 'postgres';
    const pgPort = process.env.POSTGRES_PORT || '5432';
    const pgUser = process.env.POSTGRES_USER || 'orchestrator';
    const pgPassword = process.env.POSTGRES_PASSWORD;
    const pgDb = process.env.POSTGRES_DB || 'homelab_orchestrator';

    if (!pgPassword) throw new Error('POSTGRES_PASSWORD not configured');

    await ensureRepo();

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const tmpDir = path.join(os.tmpdir(), `pg-basebackup-${timestamp}`);
    const baseBackupDir = path.join(tmpDir, 'base');

    try {
      await fs.mkdir(baseBackupDir, { recursive: true });

      await logger.info('Running pg_basebackup for PITR...');
      await execFileAsync(
        'pg_basebackup',
        [
          '-h',
          pgHost,
          '-p',
          pgPort,
          '-U',
          pgUser,
          '-D',
          baseBackupDir,
          '-Ft', // tar format
          '-z', // gzip
          '-P',
          '-X',
          'stream',
          '--wal-method=stream',
        ],
        {
          timeout: 1800000,
          env: {
            ...process.env,
            PGPASSWORD: pgPassword,
            PGDATABASE: pgDb,
          },
        }
      );

      // Copy current WAL archive so the backup is immediately restorable
      const walArchiveDir = path.join(tmpDir, 'wal-archive');
      await fs.mkdir(walArchiveDir, { recursive: true });
      try {
        await copyDir('/wal-archive', walArchiveDir);
        await logger.info('Copied archived WAL segments into backup bundle.');
      } catch (err: any) {
        await logger.warn(`Could not copy WAL archive: ${err.message}`);
      }

      // Persist a tiny manifest with restore instructions
      const manifest = {
        createdAt: new Date().toISOString(),
        pgHost,
        pgPort,
        pgUser,
        walArchiveIncluded: true,
        restoreHint: 'See docs/operations/pitr.md',
      };
      await fs.writeFile(
        path.join(tmpDir, 'backup.manifest.json'),
        JSON.stringify(manifest, null, 2)
      );

      const stat = await dirSize(tmpDir);

      await logger.info('Backing up base backup + WAL archive to restic...');
      const output = await restic([
        'backup',
        tmpDir,
        '--tag',
        'postgres-basebackup',
        '--tag',
        `ts:${timestamp}`,
        '--json',
      ]);

      const snapshotId = extractSnapshotId(output);

      return {
        snapshotId,
        storagePath: `restic:${snapshotId}`,
        sizeBytes: stat,
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  /**
   * Terraform state backup via restic.
   */
  async backupTfState(logger: JobLogger): Promise<BackupResult> {
    await ensureRepo();

    try {
      await fs.access(TF_WORKSPACE_DIR);
    } catch {
      throw new Error(`Terraform workspace directory not found: ${TF_WORKSPACE_DIR}`);
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

    await logger.info('Backing up Terraform state to restic...');
    const output = await restic([
      'backup',
      TF_WORKSPACE_DIR,
      '--tag',
      'tf-state',
      '--tag',
      `ts:${timestamp}`,
      '--json',
    ]);

    const snapshotId = extractSnapshotId(output);

    // Get approximate size from restic stats
    let sizeBytes = BigInt(0);
    try {
      const stats = await restic(['stats', snapshotId, '--json']);
      const parsed = JSON.parse(stats);
      sizeBytes = BigInt(parsed.total_size || 0);
    } catch {
      /* non-critical */
    }

    return {
      snapshotId,
      storagePath: `restic:${snapshotId}`,
      sizeBytes,
    };
  }

  /**
   * OpenBao snapshot via API (raft snapshot).
   * Falls back to SSH tar if API unavailable.
   */
  async backupOpenBao(logger: JobLogger): Promise<BackupResult> {
    await ensureRepo();

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const tmpDir = path.join(os.tmpdir(), `openbao-backup-${timestamp}`);
    const snapshotFile = path.join(tmpDir, 'openbao-snapshot.gz');

    try {
      await fs.mkdir(tmpDir, { recursive: true });

      // Try OpenBao API raft snapshot first
      const { getOpenBaoClient } = await import('./openbao-factory.js');
      const bao = await getOpenBaoClient();

      if (bao) {
        try {
          await logger.info('Taking OpenBao raft snapshot via API...');
          const result = await bao.request<ArrayBuffer>('sys/storage/raft/snapshot', {
            method: 'GET',
          });
          await fs.writeFile(snapshotFile, Buffer.from(result as ArrayBuffer));
        } catch (err: any) {
          await logger.warn(`Raft snapshot failed: ${err.message}, falling back to SSH...`);
          await this.sshBackupOpenBao(snapshotFile, logger);
        }
      } else {
        await this.sshBackupOpenBao(snapshotFile, logger);
      }

      await logger.info('Backing up to restic repository...');
      const output = await restic([
        'backup',
        tmpDir,
        '--tag',
        'openbao',
        '--tag',
        `ts:${timestamp}`,
        '--json',
      ]);

      const snapshotId = extractSnapshotId(output);
      const stat = await fs.stat(snapshotFile);

      return {
        snapshotId,
        storagePath: `restic:${snapshotId}`,
        sizeBytes: BigInt(stat.size),
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  /**
   * SSH-based OpenBao backup (fallback when API raft snapshot unavailable).
   */
  private async sshBackupOpenBao(targetFile: string, logger: JobLogger): Promise<void> {
    const openbaoService = await serviceRepository.findFirst({
      where: { catalogSlug: 'openbao', status: 'RUNNING' },
      include: { server: { include: { provider: true } } },
    });

    if (!openbaoService?.ipAddress) {
      throw new Error('No running OpenBao service found');
    }

    const creds = openbaoService.server.provider.credentials as Record<string, unknown>;
    const sshArgs = [
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      'UserKnownHostsFile=/dev/null',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=10',
    ];

    // Prefer mounted key
    const mountedKey = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
    try {
      await fs.access(mountedKey);
      sshArgs.push('-i', mountedKey);
    } catch {
      /* no mounted key */
    }

    if (creds.sshJumpHost) {
      const jumpHost = String(creds.sshJumpHost);
      const bastionKey = mountedKey;
      sshArgs.push(
        '-o',
        `ProxyCommand=ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i '${bastionKey}' -W %h:%p '${jumpHost.replace(/'/g, "'\\''")}'`
      );
    }

    await logger.info(`SSH backup from ${openbaoService.ipAddress}...`);

    const { stdout } = await execFileAsync(
      'ssh',
      [...sshArgs, `deploy@${openbaoService.ipAddress}`, 'sudo tar -czf - -C /opt/openbao data'],
      {
        timeout: 300000,
        maxBuffer: 500 * 1024 * 1024,
        encoding: 'buffer' as BufferEncoding,
      }
    );

    await fs.writeFile(targetFile, stdout as unknown as Buffer);
  }

  /**
   * Proxmox VM snapshots for all managed VMs.
   */
  async backupVmSnapshots(
    logger: JobLogger,
    config?: { vmIds?: number[] }
  ): Promise<{ vmSnapshots: Array<{ vmId: number; snapshotName: string }> }> {
    const timestamp = new Date().toISOString().replace(/[:.T]/g, '').slice(0, 15);
    const snapshotName = `backup-${timestamp}`;

    let vmIds: number[] = config?.vmIds ?? [];

    if (vmIds.length === 0) {
      const services = await serviceRepository.findMany({
        where: { status: 'RUNNING', vmId: { not: null } },
        select: { vmId: true },
      });
      vmIds = services.map((s) => s.vmId!);
    }

    if (vmIds.length === 0) {
      throw new Error('No VMs to snapshot');
    }

    const provider = await providerRepository.findFirst({
      where: { type: 'PROXMOX', status: 'CONNECTED' },
    });

    if (!provider) throw new Error('No connected Proxmox provider found');

    const infra = createProvider(provider.type, provider.credentials as Record<string, unknown>);

    const results: Array<{ vmId: number; snapshotName: string }> = [];

    for (const vmId of vmIds) {
      try {
        await logger.info(`Creating snapshot '${snapshotName}' for VM ${vmId}...`);
        await infra.createSnapshot(String(vmId), snapshotName, 'Automated backup');
        results.push({ vmId, snapshotName });
      } catch (err: any) {
        await logger.warn(`Snapshot failed for VM ${vmId}: ${err.message}`);
      }
    }

    infra.disconnect();
    return { vmSnapshots: results };
  }

  /**
   * Oracle APEX database backup via expdp + APEX app export.
   * Streams the result into a restic repository.
   */
  async backupOracleApex(
    logger: JobLogger,
    config: { serviceId: string; method?: 'expdp' | 'rman'; includeApexExport?: boolean }
  ): Promise<BackupResult> {
    const { serviceId, method = 'expdp', includeApexExport = true } = config;

    const service = await serviceRepository.findUnique({ where: { id: serviceId } });
    if (!service) throw new Error('Service not found');
    if (service.catalogSlug !== 'apex') throw new Error('Service is not an APEX service');

    await ensureRepo();

    const targets = await resolveApexTargets(service);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const remoteBackupDir = `/tmp/orchestrator-backup-${timestamp}`;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `apex-backup-${serviceId}-`));

    try {
      // 1. Create remote backup directory
      await runOnDb(targets, `mkdir -p ${remoteBackupDir}`);

      // 2. Run database backup (expdp or rman)
      if (method === 'rman') {
        await uploadRuntimeScript(targets, 'db-backup-rman.sh', '/tmp/db-backup-rman.sh');
        await logger.info('Running RMAN backup...');
        await runOnDb(targets, `sudo /tmp/db-backup-rman.sh ${remoteBackupDir}`, {
          timeout: 1800000,
        });
      } else {
        await uploadRuntimeScript(targets, 'db-backup-expdp.sh', '/tmp/db-backup-expdp.sh');
        // Determine schemas from workspace config
        const config = (service.config as Record<string, unknown>) || {};
        const schemas = ['CENTRAL'];
        if (config.workspace_name) schemas.push(String(config.workspace_name));
        if (config.install_nexus_schema) schemas.push('NXS', 'NXS_LOG');
        if (config.install_custom_app) schemas.push('LIB', 'LIB_LOG', 'PORTFOLIO');

        await logger.info(`Running expdp backup for schemas: ${schemas.join(', ')}...`);
        await runOnDb(
          targets,
          `sudo PDB_NAME=${getApexPdbName(service)} /tmp/db-backup-expdp.sh ${remoteBackupDir} ${schemas.join(' ')}`,
          { timeout: 1800000 }
        );
      }

      // 3. Run APEX app export if requested
      if (includeApexExport) {
        await uploadRuntimeScript(targets, 'apex-export.sh', '/tmp/apex-export.sh');
        const config = (service.config as Record<string, unknown>) || {};
        const workspace = (config.workspace_name as string) || 'CENTRAL';
        const appIds = [100, 101, 102, 103, 104, 105]; // default Nexus apps

        await logger.info('Running APEX application export...');
        await runOnDb(targets, `WORKSPACE=${workspace} /tmp/apex-export.sh ${appIds.join(' ')}`, {
          timeout: 600000,
        });

        // Copy APEX export into backup dir
        const { stdout: exportDir } = await runOnDb(targets, 'ls -td /tmp/apex_export_* | head -1');
        await runOnDb(
          targets,
          `cp -r ${exportDir.trim()}/* ${remoteBackupDir}/ 2>/dev/null || true`
        );
      }

      // 4. Create tarball on DB VM
      const tarballName = `oracle-apex-backup-${timestamp}.tar.gz`;
      const remoteTarball = `/tmp/${tarballName}`;
      await logger.info('Creating tarball...');
      await runOnDb(targets, `tar -czf ${remoteTarball} -C ${remoteBackupDir} .`);

      // 5. Download tarball
      const localTarball = path.join(tmpDir, tarballName);
      await execFileAsync(
        'scp',
        [...targets.scpArgs, `deploy@${targets.dbIp}:${remoteTarball}`, localTarball],
        {
          timeout: 1800000,
        }
      );

      // 6. Upload to restic
      await logger.info('Uploading to restic repository...');
      const output = await restic([
        'backup',
        localTarball,
        '--tag',
        'oracle-apex',
        '--tag',
        `svc:${serviceId}`,
        '--tag',
        `ts:${timestamp}`,
        '--json',
      ]);

      const snapshotId = extractSnapshotId(output);
      const stat = await fs.stat(localTarball);

      // 7. Cleanup remote
      await runOnDb(
        targets,
        `rm -rf ${remoteBackupDir} ${remoteTarball} /tmp/db-backup-expdp.sh /tmp/db-backup-rman.sh /tmp/apex-export.sh`
      ).catch(() => {});

      return {
        snapshotId,
        storagePath: `restic:${snapshotId}`,
        sizeBytes: BigInt(stat.size),
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Backup service data via SSH (tar + download + restic).
   * Used for game servers (/opt/game-server/data) and other service-specific data.
   */
  async backupServiceData(
    logger: JobLogger,
    config?: { serviceId?: string }
  ): Promise<BackupResult> {
    const ssh2 = await import('ssh2');
    const { readFileSync } = await import('fs');

    // Find services to back up
    const where: Record<string, unknown> = {
      status: 'RUNNING',
      vmId: { not: null },
      ipAddress: { not: null },
    };
    if (config?.serviceId) where.id = config.serviceId;
    else where.catalogSlug = 'game-server'; // Default: back up all game servers

    const services = await serviceRepository.findMany({
      where,
      select: {
        id: true,
        name: true,
        ipAddress: true,
        catalogSlug: true,
        server: { select: { provider: { select: { credentials: true } } } },
      },
    });

    if (services.length === 0) throw new Error('No services to back up');

    await ensureRepo();

    const sshKeyPath = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';
    let privateKey: Buffer;
    try {
      privateKey = readFileSync(sshKeyPath);
    } catch {
      throw new Error('SSH key not available for service data backup');
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'service-backup-'));
    let totalSize = BigInt(0);

    try {
      for (const svc of services) {
        await logger.info(`Backing up data from ${svc.name} (${svc.ipAddress})...`);

        const creds = svc.server.provider.credentials as Record<string, unknown>;
        const jumpHost = creds.sshJumpHost as string | undefined;
        const dataPath =
          svc.catalogSlug === 'game-server' ? '/opt/game-server/data' : '/opt/service-data';
        const archiveName = `${svc.catalogSlug}-${svc.id}.tar.gz`;
        const localArchive = path.join(tmpDir, archiveName);

        await new Promise<void>((resolve, reject) => {
          const doBackup = (client: InstanceType<typeof ssh2.Client>) => {
            // For game servers: pause auto-save before the tar to ensure a
            // consistent snapshot. Without this, Minecraft can be mid-write on
            // a chunk file while tar reads it, producing a corrupt backup.
            //
            // The save-all/save-off/save-on dance is the standard Minecraft
            // backup procedure (works on Vanilla, Paper, Spigot, etc.):
            //   1. save-all flush  — force-write all pending data to disk
            //   2. save-off        — disable auto-save
            //   3. <tar>           — take the snapshot
            //   4. save-on         — re-enable auto-save
            //
            // rcon-cli runs inside the rootless container, so we need
            // XDG_RUNTIME_DIR set. The `|| true` on save-off/save-on prevents
            // backup failure if RCON is unreachable (e.g. server is stopped).
            const isGameServer = svc.catalogSlug === 'game-server';
            const rconPrefix =
              'XDG_RUNTIME_DIR=/run/user/$(id -u) podman exec game-server rcon-cli';
            const preBackupCmd = isGameServer
              ? `${rconPrefix} save-all flush 2>/dev/null || true; sleep 2; ${rconPrefix} save-off 2>/dev/null || true; sleep 1; `
              : '';
            const postBackupCmd = isGameServer ? `; ${rconPrefix} save-on 2>/dev/null || true` : '';

            // Exclude regeneratable data from game server backups:
            //   bluemap/       — 3.7G+ of rendered tiles, rebuilt by BlueMap on start
            //   cache/         — Paper's download cache
            //   libraries/     — plugin dependency JARs, re-downloaded on start
            //   versions/      — Paper server JAR versions, re-downloaded
            //   logs/          — diagnostic logs, not worth backing up
            //   crash-reports/ — ditto
            // Only world data, plugins (configs), and player data remain.
            const excludes = isGameServer
              ? '--exclude=./bluemap --exclude=./cache --exclude=./libraries --exclude=./versions --exclude=./logs --exclude=./crash-reports '
              : '';
            const fullCmd = `${preBackupCmd}sudo tar czf - ${excludes}-C ${dataPath} . 2>/dev/null${postBackupCmd}`;

            client.exec(fullCmd, (err: Error | undefined, stream: any) => {
              if (err) {
                client.end();
                reject(err);
                return;
              }

              const chunks: Buffer[] = [];
              stream.on('data', (chunk: Buffer) => chunks.push(chunk));
              stream.on('close', async () => {
                const archive = Buffer.concat(chunks);
                await fs.writeFile(localArchive, archive);
                totalSize += BigInt(archive.length);
                client.end();
                resolve();
              });
              stream.stderr.on('data', () => {}); // Ignore tar warnings + rcon output
            });
          };

          const targetClient = new ssh2.Client();
          const connectOpts: Record<string, unknown> = {
            host: svc.ipAddress,
            port: 22,
            username: 'deploy',
            privateKey,
            readyTimeout: 15000,
          };

          if (jumpHost) {
            const bastion = new ssh2.Client();
            bastion.on('ready', () => {
              bastion.forwardOut('127.0.0.1', 0, svc.ipAddress!, 22, (err, stream) => {
                if (err) {
                  bastion.end();
                  reject(err);
                  return;
                }
                targetClient.on('ready', () => doBackup(targetClient));
                targetClient.on('error', (e) => {
                  bastion.end();
                  reject(e);
                });
                targetClient.connect({
                  ...connectOpts,
                  host: undefined,
                  port: undefined,
                  sock: stream,
                });
              });
            });
            bastion.on('error', reject);
            const bastionUser = (creds.sshUsername as string) || 'root';
            bastion.connect({
              host: jumpHost.replace(/.*@/, ''),
              port: 22,
              username: bastionUser,
              privateKey,
              readyTimeout: 15000,
            });
            targetClient.on('close', () => bastion.end());
          } else {
            targetClient.on('ready', () => doBackup(targetClient));
            targetClient.on('error', reject);
            targetClient.connect(connectOpts);
          }
        });

        await logger.info(`  ${archiveName}: ${(Number(totalSize) / 1024 / 1024).toFixed(1)} MB`);
      }

      // Store in restic
      const output = await restic(['backup', '--json', tmpDir, '--tag', 'service-data']);
      const snapshotId = extractSnapshotId(output);

      return {
        snapshotId,
        storagePath: `restic://${RESTIC_REPO}/service-data`,
        sizeBytes: totalSize,
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }

  /**
   * Restore a restic snapshot.
   */
  async restore(snapshotId: string, targetDir: string, logger: JobLogger): Promise<void> {
    await logger.info(`Restoring restic snapshot ${snapshotId} to ${targetDir}...`);
    await restic(['restore', snapshotId, '--target', targetDir]);
    await logger.info('Restore complete.');
  }

  /**
   * Run restic check on a snapshot (read-data-subset for speed).
   */
  async check(snapshotId: string, logger: JobLogger, samplePercent = 10): Promise<void> {
    await logger.info(
      `Running restic check on snapshot ${snapshotId} (reading ${samplePercent}% of data)...`
    );
    await restic(['check', '--read-data-subset', `${samplePercent}%`, snapshotId], {
      timeout: 3600000,
    });
    await logger.info('Restic check passed.');
  }

  /**
   * List restic snapshots, optionally filtered by tag.
   */
  async listSnapshots(tag?: string): Promise<Record<string, unknown>[]> {
    const args = ['snapshots', '--json'];
    if (tag) args.push('--tag', tag);
    const output = await restic(args);
    try {
      return JSON.parse(output);
    } catch {
      return [];
    }
  }

  /**
   * Remove WAL archive segments older than the configured retention.
   * The default retention is 14 days; PITR is only possible within this
   * window unless a base backup snapshot is restored. Set WAL_ARCHIVE_RETENTION_DAYS
   * to adjust.
   */
  async cleanupWalArchive(
    logger: JobLogger
  ): Promise<{ scanned: number; removed: number; bytesFreed: bigint }> {
    const retentionDays = parseInt(process.env.WAL_ARCHIVE_RETENTION_DAYS || '14', 10);
    const archiveDir = process.env.WAL_ARCHIVE_DIR || '/wal-archive';
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

    let scanned = 0;
    let removed = 0;
    let bytesFreed = BigInt(0);

    async function walk(dir: string): Promise<void> {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(fullPath);
        } else {
          scanned++;
          const s = await stat(fullPath);
          if (s.mtime < cutoff) {
            await unlink(fullPath);
            removed++;
            bytesFreed += BigInt(s.size);
          }
        }
      }
    }

    try {
      await walk(archiveDir);
    } catch (err: any) {
      await logger.warn(`WAL archive cleanup skipped: ${err.message}`);
      return { scanned, removed, bytesFreed };
    }

    if (removed > 0) {
      await logger.info(
        `WAL archive cleanup: removed ${removed}/${scanned} files, freed ${(Number(bytesFreed) / 1024 / 1024).toFixed(1)} MB`
      );
    }
    return { scanned, removed, bytesFreed };
  }

  /**
   * Cleanup expired backups + prune restic repository.
   */
  async cleanupExpired(logger: JobLogger): Promise<number> {
    // Mark expired DB records
    const expired = await backupRepository.findMany({
      where: {
        status: 'COMPLETED',
        expiresAt: { lt: new Date() },
      },
    });

    let cleaned = 0;
    for (const backup of expired) {
      await backupRepository.update({
        where: { id: backup.id },
        data: { status: 'EXPIRED' },
      });
      cleaned++;
    }

    // WAL archive cleanup (PITR retention)
    await this.cleanupWalArchive(logger);

    // Prune restic (remove unreferenced data). Derive the retention window
    // from enabled backup schedules instead of using a hardcoded policy.
    try {
      await logger.info('Pruning restic repository...');
      const schedules = await backupScheduleRepository.findMany({
        where: { enabled: true },
      });
      const maxRetentionDays = Math.max(
        ...schedules.map((s) => s.retentionDays),
        7
      );
      await restic([
        'forget',
        '--keep-within',
        `${maxRetentionDays}d`,
        '--prune',
      ]);
    } catch (err: any) {
      await logger.warn(`Restic prune failed: ${err.message}`);
    }

    // Cleanup old VM snapshots
    const vmSchedule = await backupScheduleRepository.findFirst({
      where: { type: 'VM_SNAPSHOT', enabled: true },
    });

    if (vmSchedule) {
      const cutoff = new Date(Date.now() - vmSchedule.retentionDays * 24 * 60 * 60 * 1000);
      const oldVmBackups = await backupRepository.findMany({
        where: {
          type: 'VM_SNAPSHOT',
          status: 'COMPLETED',
          createdAt: { lt: cutoff },
        },
      });

      for (const backup of oldVmBackups) {
        const meta = backup.metadata as Record<string, unknown> | null;
        if (meta?.vmSnapshots) {
          const provider = await providerRepository.findFirst({
            where: { type: 'PROXMOX', status: 'CONNECTED' },
          });

          if (provider) {
            const infra = createProvider(
              provider.type,
              provider.credentials as Record<string, unknown>
            );
            for (const snap of meta.vmSnapshots as Array<{ vmId: number; snapshotName: string }>) {
              try {
                await infra.deleteSnapshot(String(snap.vmId), snap.snapshotName);
              } catch {
                /* snapshot may already be gone */
              }
            }
            infra.disconnect();
          }
        }

        await backupRepository.update({
          where: { id: backup.id },
          data: { status: 'EXPIRED' },
        });
        cleaned++;
      }
    }

    await logger.info(`Cleaned up ${cleaned} expired backup(s)`);
    return cleaned;
  }
}

/**
 * Recursively copy a directory tree (fallback for older Node versions).
 */
async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
    } else if (entry.isSymbolicLink()) {
      const linkTarget = await fs.readlink(srcPath);
      await fs.symlink(linkTarget, destPath);
    }
  }
}

/**
 * Calculate total size of a directory tree (recursive).
 */
async function dirSize(dirPath: string): Promise<bigint> {
  let total = BigInt(0);
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await dirSize(fullPath);
    } else if (entry.isFile()) {
      const stat = await fs.stat(fullPath);
      total += BigInt(stat.size);
    }
  }
  return total;
}

/**
 * Extract snapshot ID from restic JSON output.
 */
function extractSnapshotId(jsonOutput: string): string {
  // Restic outputs one JSON object per line, the last line with "snapshot_id" is what we need
  const lines = jsonOutput.trim().split('\n');
  for (const line of lines.reverse()) {
    try {
      const obj = JSON.parse(line);
      if (obj.snapshot_id) return obj.snapshot_id;
    } catch {
      /* not json */
    }
  }
  return 'unknown';
}
