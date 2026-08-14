import { jobRepository } from '../../repositories/job.js';
import { securityScanRepository } from '../../repositories/securityScan.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { Job } from 'bullmq';
import { JobLogger } from '../log.js';

const execFileAsync = promisify(execFile);

export async function handleSecurityScan(job: Job): Promise<void> {
  const { jobId, serviceId, orgId, target } = job.data as {
    jobId: string;
    serviceId?: string;
    orgId: string;
    target?: string;
  };
  const logger = new JobLogger(jobId);

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  const scanTarget = target || '.';
  await logger.info(`Starting security scan: ${scanTarget}`);

  const scan = await securityScanRepository.create({
    data: {
      orgId,
      serviceId,
      target: scanTarget,
      status: 'RUNNING',
    },
  });

  try {
    let hasTrivy = false;
    try {
      await execFileAsync('which', ['trivy'], { timeout: 5000 });
      hasTrivy = true;
    } catch {
      await logger.warn('Trivy not installed — security scan cannot run');
    }

    if (!hasTrivy) {
      await securityScanRepository.update({
        where: { id: scan.id },
        data: { status: 'FAILED', completedAt: new Date() },
      });
      await jobRepository.update({
        where: { id: jobId },
        data: { status: 'FAILED', completedAt: new Date(), error: 'Trivy not installed' },
      });
      return;
    }

    const { stdout } = await execFileAsync(
      'trivy',
      [
        'fs',
        '--scanners',
        'vuln,secret,misconfig',
        '--severity',
        'CRITICAL,HIGH,MEDIUM,LOW',
        '--format',
        'json',
        scanTarget,
      ],
      { timeout: 600000, maxBuffer: 50 * 1024 * 1024 }
    );

    const report = JSON.parse(stdout);
    const findings: any[] = [];
    const summary = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };

    for (const result of report.Results || []) {
      for (const vuln of result.Vulnerabilities || []) {
        findings.push({
          id: vuln.VulnerabilityID,
          title: vuln.Title,
          severity: vuln.Severity,
          pkgName: vuln.PkgName,
          installedVersion: vuln.InstalledVersion,
          fixedVersion: vuln.FixedVersion,
        });
        const sev = (vuln.Severity || 'UNKNOWN').toUpperCase();
        if (sev === 'CRITICAL') summary.critical++;
        else if (sev === 'HIGH') summary.high++;
        else if (sev === 'MEDIUM') summary.medium++;
        else if (sev === 'LOW') summary.low++;
        else summary.unknown++;
      }
    }

    await logger.info(`Security scan completed: ${findings.length} findings`);

    await securityScanRepository.update({
      where: { id: scan.id },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        summary,
        findings,
      },
    });

    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', completedAt: new Date(), progress: 100 },
    });
  } catch (err: any) {
    await logger.error(`Security scan failed: ${err.message}`);
    await securityScanRepository.update({
      where: { id: scan.id },
      data: { status: 'FAILED', completedAt: new Date() },
    });
    await jobRepository.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: err.message },
    });
  }
}
