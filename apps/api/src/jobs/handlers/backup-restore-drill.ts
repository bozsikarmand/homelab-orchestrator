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
    proc.stderr.on('data', (data: Buffer) => {
      stderr += data.toString();
    });
    proc.on('error', reject);
    proc.on('close', (code: number | null) => {
      if (code === 0) resolve();
      else reject(new Error(stderr || `Command exited with code ${code}`));
    });
    proc.stdin.write(input);
    proc.stdin.end();
  });
}

export async function handleBackupRestoreDrill(job: Job): Promise<void> {
  const { jobId } = job.data as { jobId: string };
  const logger = new JobLogger(jobId);
  const service = new BackupService();
  const startedAt = Date.now();

  await logger.info('Starting backup restore drill');

  const backup = await backupRepository.findFirst({
    where: { status: 'COMPLETED', type: 'POSTGRES_DUMP' },
    orderBy: { completedAt: 'desc' },
  });

  if (!backup) {
    await logger.warn('No completed PostgreSQL dump backup found for restore drill');
    return;
  }

  const meta = backup.metadata as Record<string, unknown> | undefined;
  const snapshotId = meta?.resticSnapshotId as string | undefined;
  if (!snapshotId) {
    throw new Error('No restic snapshot ID in backup metadata');
  }

  const targetDir = path.join(os.tmpdir(), `restore-drill-${backup.id}`);
  let verified = false;
  let error: string | undefined;

  try {
    await logger.info(`Restoring snapshot ${snapshotId} for backup ${backup.id}`);
    await service.restore(snapshotId, targetDir, logger);
    await logger.progress(25);

    const dumpFile = (
      await execFileAsync('find', [
        targetDir,
        '-type',
        'f',
        '(',
        '-name',
        '*.sql',
        '-o',
        '-name',
        '*.dump',
        '-o',
        '-name',
        '*.pgdump',
        ')',
      ])
    ).stdout
      .trim()
      .split('\n')[0];
    if (!dumpFile) throw new Error('No PostgreSQL dump file found in restored snapshot');

    const containerName = `restore-drill-${backup.id.slice(0, 8)}`;
    await logger.info(`Starting temporary drill database ${containerName}...`);
    await execFileAsync(
      'docker',
      [
        'run',
        '-d',
        '--rm',
        '--name',
        containerName,
        '-e',
        'POSTGRES_PASSWORD=drill',
        '-p',
        '0:5432',
        'postgres:16-alpine',
      ],
      { timeout: 120000 }
    );

    try {
      let ready = false;
      for (let i = 0; i < 30; i++) {
        try {
          await execFileAsync('docker', ['exec', containerName, 'pg_isready', '-U', 'postgres'], {
            timeout: 5000,
          });
          ready = true;
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
      if (!ready) throw new Error('Temporary drill database did not become ready');

      await logger.progress(50);
      await logger.info('Restoring dump into temporary database...');
      const dumpBuffer = await readFile(dumpFile);
      await execWithStdin(
        'docker',
        ['exec', '-i', containerName, 'pg_restore', '-U', 'postgres', '-d', 'postgres'],
        dumpBuffer
      );

      await logger.progress(75);
      await logger.info('Running drill smoke test query...');
      await execFileAsync(
        'docker',
        ['exec', containerName, 'psql', '-U', 'postgres', '-c', 'SELECT version();'],
        { timeout: 30000 }
      );
      await logger.info('Drill smoke test query succeeded');
      verified = true;
    } finally {
      await execFileAsync('docker', ['rm', '-f', containerName], { timeout: 60000 }).catch(
        () => {}
      );
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    await logger.error(error || 'Restore drill failed');
  } finally {
    await execFileAsync('rm', ['-rf', targetDir], { timeout: 60000 }).catch(() => {});
  }

  const durationMs = Date.now() - startedAt;
  const drillResult = {
    status: verified ? 'OK' : 'FAILED',
    durationMs,
    error: error || null,
    verifiedAt: new Date().toISOString(),
  };

  const updatedMetadata = { ...(meta ?? {}), drill: drillResult };
  await backupRepository.update({
    where: { id: backup.id },
    data: {
      metadata: updatedMetadata as object,
    },
  });

  await logger.info(`Restore drill completed in ${durationMs}ms: ${drillResult.status}`);

  if (!verified) {
    throw new Error(error || 'Restore drill failed');
  }
}
