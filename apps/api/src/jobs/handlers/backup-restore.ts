import { backupRepository } from '../../repositories/backup.js';
import { serviceRepository } from '../../repositories/service.js';
import { Job } from 'bullmq';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs/promises';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { JobLogger } from '../log.js';
import { BackupService } from '../../services/backup.js';

const execFileAsync = promisify(execFile);

export async function handleBackupRestore(job: Job): Promise<void> {
  const { jobId, backupId } = job.data;
  const logger = new JobLogger(jobId);
  const service = new BackupService();

  const backup = await backupRepository.findUnique({ where: { id: backupId } });
  if (!backup) throw new Error('Backup not found');
  if (backup.status !== 'COMPLETED')
    throw new Error(`Backup status is ${backup.status}, expected COMPLETED`);

  const meta = backup.metadata as any;
  const snapshotId = meta?.resticSnapshotId;

  await logger.info(`Restoring ${backup.type} backup...`);
  await logger.progress(10);

  switch (backup.type) {
    case 'POSTGRES_DUMP':
    case 'TF_STATE':
    case 'OPENBAO_SNAPSHOT': {
      if (!snapshotId) throw new Error('No restic snapshot ID in backup metadata');
      const targetDir = path.join(os.tmpdir(), `restore-${backupId}`);
      await service.restore(snapshotId, targetDir, logger);
      await logger.info(`Files restored to ${targetDir}`);
      if (backup.type === 'POSTGRES_DUMP') {
        await logger.info('Run: pg_restore --clean --if-exists -d $DATABASE_URL <dump-file>');
      } else if (backup.type === 'TF_STATE') {
        await logger.info('Terraform state files restored. Move to workspace dir if needed.');
      } else {
        await logger.info('Stop OpenBao → replace /opt/openbao/data → restart.');
      }
      break;
    }

    case 'VM_SNAPSHOT': {
      await logger.info('VM snapshot restore must be done via Proxmox UI or API.');
      const snapshots = meta?.vmSnapshots;
      if (snapshots) {
        for (const snap of snapshots) {
          await logger.info(`  VM ${snap.vmId}: snapshot "${snap.snapshotName}"`);
        }
      }
      break;
    }

    case 'SERVICE_DATA': {
      if (!snapshotId) throw new Error('No restic snapshot ID in backup metadata');

      // Find the running game-server to restore into.
      const target = await serviceRepository.findFirst({
        where: { catalogSlug: 'game-server', status: 'RUNNING', ipAddress: { not: null } },
        include: { server: { include: { provider: true } } },
      });
      if (!target?.ipAddress) {
        throw new Error('No running game-server found to restore into');
      }

      const creds = target.server.provider.credentials as Record<string, unknown>;
      const jumpHost = creds.sshJumpHost as string | undefined;
      const sshKey = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';

      const sshArgs = [
        '-o',
        'StrictHostKeyChecking=no',
        '-o',
        'UserKnownHostsFile=/dev/null',
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=10',
        '-i',
        sshKey,
      ];
      if (jumpHost) {
        sshArgs.push(
          '-o',
          `ProxyCommand=ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i '${sshKey}' -W %h:%p '${jumpHost}'`
        );
      }
      const sshTarget = `deploy@${target.ipAddress}`;
      const ssh = (cmd: string) =>
        execFileAsync('ssh', [...sshArgs, sshTarget, cmd], { timeout: 600000 });

      // 1. Extract the snapshot to a tmp dir on the orchestrator container
      const stagingDir = path.join(os.tmpdir(), `restore-${backupId}`);
      await service.restore(snapshotId, stagingDir, logger);
      await logger.progress(40);

      // 2. Push the staged data to the game server VM via rsync over ssh
      const remoteStaging = `/tmp/restore-${backupId}`;
      await logger.info(`Uploading restored files to ${target.ipAddress}:${remoteStaging}...`);
      await execFileAsync(
        'rsync',
        [
          '-az',
          '-e',
          `ssh ${sshArgs.join(' ')}`,
          `${stagingDir}/`,
          `${sshTarget}:${remoteStaging}/`,
        ],
        { timeout: 1800000 }
      );
      await logger.progress(70);

      // 3. Stop the game server, swap the data dir, restart
      await logger.info('Stopping game-server systemd unit...');
      await ssh('XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user stop game-server');

      await logger.info('Replacing /opt/game-server/data with restored snapshot...');
      // Find the actual data dir inside the staged tree (restic preserves the
      // original absolute path, e.g. /tmp/restore-XXX/opt/game-server/data).
      // Move current data aside, then mv the restored dir into place.
      const swapCmd = [
        `set -e`,
        `STAGE=${remoteStaging}`,
        `SRC=$(find $STAGE -type d -name data -path '*game-server*' | head -1)`,
        `if [ -z "$SRC" ]; then echo "no data dir found in restore"; exit 1; fi`,
        `sudo rm -rf /opt/game-server/data.prev || true`,
        `sudo mv /opt/game-server/data /opt/game-server/data.prev`,
        `sudo mv "$SRC" /opt/game-server/data`,
        `sudo chown -R deploy:deploy /opt/game-server/data`,
        `sudo rm -rf $STAGE`,
      ].join(' && ');
      await ssh(swapCmd);

      await logger.info('Starting game-server systemd unit...');
      await ssh('XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user start game-server');

      // Local cleanup
      try {
        await execFileAsync('rm', ['-rf', stagingDir]);
      } catch {
        /* best effort */
      }

      await logger.info(
        `Game world restored. Previous data preserved at /opt/game-server/data.prev on ${target.ipAddress}.`
      );
      break;
    }

    case 'ORACLE_EXPDB':
    case 'APEX_EXPORT': {
      if (!snapshotId) throw new Error('No restic snapshot ID in backup metadata');
      if (!job.data.confirmServiceId)
        throw new Error('confirmServiceId is required for APEX restore');
      if (!job.data.overwrite) throw new Error('overwrite: true is required for APEX restore');

      const apexService = await serviceRepository.findUnique({
        where: { id: job.data.confirmServiceId },
        include: { server: { include: { provider: true } } },
      });
      if (!apexService) throw new Error('Target APEX service not found');
      if (apexService.catalogSlug !== 'apex')
        throw new Error('Target service is not an APEX service');

      const { resolveApexTargets, runOnDb, scpToDb, uploadRuntimeScript, getApexPdbName } =
        await import('../../services/apex/common.js');
      const targets = await resolveApexTargets(apexService);

      // 1. Extract the snapshot locally
      const stagingDir = path.join(os.tmpdir(), `restore-${backupId}`);
      await service.restore(snapshotId, stagingDir, logger);
      await logger.progress(30);

      // 2. Find the tarball inside the staging dir
      const files = await fs.readdir(stagingDir);
      const tarball = files.find((f) => f.endsWith('.tar.gz'));
      if (!tarball) throw new Error('No tarball found in restored snapshot');

      // 3. Upload tarball to DB VM
      const remoteTarball = `/tmp/${tarball}`;
      await scpToDb(targets, path.join(stagingDir, tarball), remoteTarball);
      await logger.progress(50);

      // 4. Extract on DB VM
      const remoteRestoreDir = `/tmp/apex-restore-${backupId}`;
      await runOnDb(
        targets,
        `mkdir -p ${remoteRestoreDir} && tar -xzf ${remoteTarball} -C ${remoteRestoreDir}`
      );
      await logger.progress(60);

      // 5. Run restore script
      await uploadRuntimeScript(targets, 'db-restore.sh', '/tmp/db-restore.sh');
      await logger.info('Running database restore...');
      await runOnDb(
        targets,
        `sudo PDB_NAME=${getApexPdbName(apexService)} /tmp/db-restore.sh ${remoteRestoreDir}`,
        { timeout: 1800000 }
      );
      await logger.progress(90);

      // 6. Cleanup
      await runOnDb(
        targets,
        `rm -rf ${remoteRestoreDir} ${remoteTarball} /tmp/db-restore.sh`
      ).catch(() => {});
      try {
        await execFileAsync('rm', ['-rf', stagingDir]);
      } catch {
        /* best effort */
      }

      await logger.info('APEX database restore completed.');
      break;
    }

    default:
      throw new Error(`Unsupported restore type: ${backup.type}`);
  }

  await logger.progress(100);
  await logger.info('Restore guidance complete.');
}
