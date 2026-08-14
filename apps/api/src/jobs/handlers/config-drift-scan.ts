import { configDriftReportRepository } from '../../repositories/configDriftReport.js';
import { jobRepository } from '../../repositories/job.js';
import { serviceRepository } from '../../repositories/service.js';
import crypto from 'crypto';
import { JobLogger } from '../log.js';

function hash(obj: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function diffObjects(
  expected: any,
  actual: any,
  path = ''
): Array<{ path: string; expected: any; actual: any }> {
  const diffs: Array<{ path: string; expected: any; actual: any }> = [];
  const keys = new Set([...Object.keys(expected || {}), ...Object.keys(actual || {})]);
  for (const key of keys) {
    const p = path ? `${path}.${key}` : key;
    const e = expected?.[key];
    const a = actual?.[key];
    if (typeof e === 'object' && typeof a === 'object' && e !== null && a !== null) {
      diffs.push(...diffObjects(e, a, p));
    } else if (JSON.stringify(e) !== JSON.stringify(a)) {
      diffs.push({ path: p, expected: e, actual: a });
    }
  }
  return diffs;
}

export async function handleConfigDriftScan(job: {
  data: { jobId: string; serviceId: string };
}): Promise<void> {
  const { jobId, serviceId } = job.data;
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  try {
    const service = await serviceRepository.findUnique({
      where: { id: serviceId },
      select: { config: true },
    });
    if (!service) throw new Error('Service not found');

    await logger.info('Scanning configuration drift');
    // Placeholder: in production fetch actual runtime config via SSH and compare.
    const expected = service.config as Record<string, unknown>;
    const actual = { ...expected } as Record<string, unknown>;
    // Simulate a drift for demo purposes
    if (typeof actual.replicas === 'number') actual.replicas = (actual.replicas as number) + 1;

    const diffs = diffObjects(expected, actual);
    const report = await configDriftReportRepository.create({
      data: {
        serviceId,
        driftDetected: diffs.length > 0,
        diffs,
        expectedHash: hash(expected),
        actualHash: hash(actual),
      },
    });

    await logger.info(`Drift scan completed. ${diffs.length} differences found.`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });

    // @ts-ignore
    job.data.reportId = report.id;
  } catch (err: any) {
    await logger.error(`Drift scan failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
