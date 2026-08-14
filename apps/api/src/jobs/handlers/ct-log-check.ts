import { ctLogMonitorRepository } from '../../repositories/ctLogMonitor.js';
import { jobRepository } from '../../repositories/job.js';
import { JobLogger } from '../log.js';

export async function handleCtLogCheck(job: {
  data: { jobId: string; monitorId: string };
}): Promise<void> {
  const { jobId, monitorId } = job.data;
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  const monitor = await ctLogMonitorRepository.findUnique({ where: { id: monitorId } });
  if (!monitor) {
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: 'Monitor not found' },
    });
    return;
  }

  try {
    await logger.info(`Querying crt.sh for ${monitor.domain}`);
    const url = `https://crt.sh/?q=${encodeURIComponent(monitor.domain)}&output=json`;
    const res = await fetch(url, { timeout: 30000 } as any);
    if (!res.ok) throw new Error(`crt.sh returned ${res.status}`);

    const data = (await res.json()) as Array<Record<string, unknown>>;
    const entries = data.slice(0, 20).map((entry) => ({
      sha256: entry.sha256,
      subjectName: entry.name_value,
      issuerName: entry.issuer_name,
      notBefore: entry.not_before,
      notAfter: entry.not_after,
    }));

    await ctLogMonitorRepository.update({
      where: { id: monitorId },
      data: { entries: entries as any, lastCheckedAt: new Date() },
    });

    await logger.info(`Found ${entries.length} certificates`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
  } catch (err: any) {
    await logger.error(`CT log check failed: ${err.message}`);
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
