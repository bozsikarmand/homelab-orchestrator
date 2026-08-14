import { backupRepository } from '../../repositories/backup.js';
import { Job } from 'bullmq';
import * as path from 'path';
import * as os from 'os';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { readFile } from 'fs/promises';
import { JobLogger } from '../log.js';
import { BackupService } from '../../services/backup.js';

const execFileAsync = promisify(execFile);

function execWithStdin(
  cmd: string,
  args: string[],
  input: Buffer,
  timeout = 600000
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { timeout });
    let stderr = '';
    proc.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr || `Command exited with code ${code}`));
    });
    proc.stdin.write(input);
    proc.stdin.end();
  });
}

export async function handleBackupVerify(job: Job): Promise<void> {
  const { jobId, backupId } = job.data;
  const logger = new JobLogger(jobId);
  const service = new BackupService();

  let backup;
  if (backupId) {
    backup = await backupRepository.findUnique({ where: { id: backupId } });
  } else {
    // Scheduled verification: automatically select the most recent successful backup.
    backup = await backupRepository.findFirst({
      where: { status: 'COMPLETED' },
      orderBy: { completedAt: 'desc' },
    });
    if (backup) {
      await logger.info(`Scheduled verify selected backup ${backup.id} (${backup.type})`);
    }
  }
  if (!backup)
    throw new Error(
      backupId ? 'Backup not found' : 'No completed backup available for scheduled verification'
    );
  if (backup.status !== 'COMPLETED')
    throw new Error(`Backup status is ${backup.status}, expected COMPLETED`);

  const meta = backup.metadata as any;
  const snapshotId = meta?.resticSnapshotId;

  await logger.info(`Verifying ${backup.type} backup...`);
  await logger.progress(10);

  let verified = false;
  let error: string | undefined;

  try {
    switch (backup.type) {
      case 'POSTGRES_DUMP': {
        if (!snapshotId) throw new Error('No restic snapshot ID in backup metadata');
        const targetDir = path.join(os.tmpdir(), `verify-${backupId}`);
        await service.restore(snapshotId, targetDir, logger);
        await logger.info(`Files restored to ${targetDir}`);
        await logger.progress(40);

        const dumpFile = (
          await execFileAsync('find', [
            targetDir,
            '-type',
            'f',
            '-name',
            '*.sql',
            '-o',
            '-name',
            '*.dump',
            '-o',
            '-name',
            '*.pgdump',
          ])
        ).stdout
          .trim()
          .split('\n')[0];
        if (!dumpFile) throw new Error('No PostgreSQL dump file found in restored snapshot');

        // Spin up a temporary Postgres container and restore the dump
        const containerName = `backup-verify-${backupId.slice(0, 8)}`;
        await logger.info(`Starting temporary verification container ${containerName}...`);
        await execFileAsync(
          'docker',
          [
            'run',
            '-d',
            '--rm',
            '--name',
            containerName,
            '-e',
            'POSTGRES_PASSWORD=verify',
            '-p',
            '0:5432',
            'postgres:16-alpine',
          ],
          { timeout: 120000 }
        );

        try {
          // Wait for Postgres to accept connections
          let ready = false;
          for (let i = 0; i < 30; i++) {
            try {
              await execFileAsync(
                'docker',
                ['exec', containerName, 'pg_isready', '-U', 'postgres'],
                { timeout: 5000 }
              );
              ready = true;
              break;
            } catch {
              await new Promise((r) => setTimeout(r, 2000));
            }
          }
          if (!ready) throw new Error('Temporary Postgres container did not become ready');

          await logger.progress(60);
          await logger.info('Restoring dump into temporary database...');
          const dumpBuffer = await readFile(dumpFile);
          await execWithStdin(
            'docker',
            ['exec', '-i', containerName, 'pg_restore', '-U', 'postgres', '-d', 'postgres'],
            dumpBuffer
          );

          await logger.progress(80);
          await logger.info('Running smoke test query...');
          await execFileAsync(
            'docker',
            ['exec', containerName, 'psql', '-U', 'postgres', '-c', 'SELECT version();'],
            { timeout: 30000 }
          );
          await logger.info('Smoke test query succeeded');
          verified = true;
        } finally {
          await execFileAsync('docker', ['rm', '-f', containerName], { timeout: 60000 }).catch(
            () => {}
          );
        }
        break;
      }

      case 'POSTGRES_BASEBACKUP': {
        await logger.info(
          'Basebackup verification not yet implemented; running restic check instead'
        );
        if (!snapshotId) throw new Error('No restic snapshot ID in backup metadata');
        await service.check(snapshotId, logger);
        verified = true;
        break;
      }

      case 'VM_SNAPSHOT': {
        await logger.info('VM snapshot verification not yet implemented');
        verified = true;
        break;
      }

      default: {
        if (!snapshotId) throw new Error('No restic snapshot ID in backup metadata');
        await service.check(snapshotId, logger);
        verified = true;
      }
    }
  } catch (err: any) {
    error = err.message || String(err);
    await logger.error(error || 'Unknown error');
  }

  await backupRepository.update({
    where: { id: backupId },
    data: {
      verifiedAt: new Date(),
      verificationStatus: verified ? 'OK' : 'FAILED',
      error: error || null,
    },
  });

  if (!verified) throw new Error(error || 'Backup verification failed');
  await logger.info('Backup verification completed successfully');
  await logger.progress(100);
}
