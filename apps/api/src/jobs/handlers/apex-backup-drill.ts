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

/**
 * Restore drill: restores the latest completed ORACLE_EXPDB backup of the
 * service into throwaway <schema>_DRILL users on the DB VM, verifies object
 * counts, and drops them again. Proves the backup is actually restorable
 * without touching production schemas.
 */
export async function handleApexBackupDrill(job: Job): Promise<void> {
  const { jobId, serviceId } = job.data;
  const logger = new JobLogger(jobId);
  const service = new BackupService();

  const apexService = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!apexService || apexService.catalogSlug !== 'apex') throw new Error('Not an APEX service');

  // Latest completed expdp backup recorded for this service
  const backup = await backupRepository.findFirst({
    where: {
      type: 'ORACLE_EXPDB',
      status: 'COMPLETED',
      metadata: { path: ['serviceId'], equals: serviceId },
    },
    orderBy: { completedAt: 'desc' },
  });
  if (!backup) {
    throw new Error(
      'No completed ORACLE_EXPDB backup recorded for this service (backups created before serviceId tracking are not eligible)'
    );
  }
  const snapshotId = (backup.metadata as any)?.resticSnapshotId;
  if (!snapshotId) throw new Error('Selected backup has no restic snapshot ID');

  await logger.info(`Restore drill for backup ${backup.id} (snapshot ${snapshotId})`);
  await logger.progress(10);

  const { resolveApexTargets, runOnDb, scpToDb, uploadRuntimeScript, getApexPdbName } =
    await import('../../services/apex/common.js');
  const targets = await resolveApexTargets(apexService);

  // 1. Extract the snapshot locally
  const stagingDir = path.join(os.tmpdir(), `drill-${backup.id}`);
  await service.restore(snapshotId, stagingDir, logger);
  await logger.progress(35);

  // 2. Find the tarball inside the staging dir
  const files = await fs.readdir(stagingDir);
  const tarball = files.find((f) => f.endsWith('.tar.gz'));
  if (!tarball) throw new Error('No tarball found in restored snapshot');

  // 3. Upload + extract on the DB VM
  const remoteTarball = `/tmp/${tarball}`;
  await scpToDb(targets, path.join(stagingDir, tarball), remoteTarball);
  const remoteDir = `/tmp/apex-drill-${jobId}`;
  await runOnDb(targets, `mkdir -p ${remoteDir} && tar -xzf ${remoteTarball} -C ${remoteDir}`);
  await logger.progress(55);

  // 4. Run the drill (impdp into <schema>_DRILL, verify, drop)
  await uploadRuntimeScript(targets, 'db-restore-drill.sh', '/tmp/db-restore-drill.sh');
  await logger.info('Running restore drill on the DB VM...');
  const result = await runOnDb(
    targets,
    `sudo PDB_NAME=${getApexPdbName(apexService)} /tmp/db-restore-drill.sh ${remoteDir}`,
    { timeout: 1800000 }
  );
  for (const line of result.stdout.split('\n')) {
    if (line.trim()) await logger.info(line.trim());
  }
  await logger.progress(90);

  // 5. Cleanup (remote + local)
  await runOnDb(targets, `rm -rf ${remoteDir} ${remoteTarball} /tmp/db-restore-drill.sh`).catch(
    () => {}
  );
  await execFileAsync('rm', ['-rf', stagingDir]).catch(() => {});

  if (!result.stdout.includes('DRILL RESULT: PASS')) {
    throw new Error('Restore drill FAILED — see job logs for details');
  }
  await logger.info('Restore drill PASSED.');
  await logger.progress(100);
}
