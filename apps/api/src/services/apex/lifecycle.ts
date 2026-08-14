/**
 * Lifecycle management for APEX services.
 *
 * Provides version inspection and one-click updates for APEX, ORDS, Tomcat,
 * and the Oracle Database (minor version updates only).
 */

import { serviceRepository } from '../../repositories/service.js';
import {
  resolveApexTargets,
  runOnDb,
  runOnWeb,
  uploadRuntimeScript,
  getApexPdbName,
} from './common.js';

export interface ApexVersions {
  apex: string | null;
  ords: string | null;
  tomcat: string | null;
  oracle: string | null;
}

export type ApexComponent = 'apex' | 'ords' | 'tomcat' | 'oracle';

/**
 * Extract a version string from command output. With a pattern, returns the
 * first capture group; without one, returns the trimmed output (or null when
 * empty).
 */
export function extractVersion(stdout: string, pattern?: RegExp): string | null {
  const out = stdout.trim();
  if (pattern) {
    const m = out.match(pattern);
    return m ? m[1] : null;
  }
  return out || null;
}

/**
 * Get installed versions of APEX components.
 */
export async function getInstalledVersions(serviceId: string): Promise<ApexVersions> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');

  const targets = await resolveApexTargets(service);
  const pdb = getApexPdbName(service);

  const [apexRes, ordsRes, tomcatRes, oracleRes] = await Promise.allSettled([
    runOnDb(
      targets,
      `sudo -u oracle bash -c "source /etc/profile.d/oracle.sh && echo \\"alter session set container = ${pdb}; select version_no from apex_release;\\" | sqlplus -s / as sysdba"`,
      { timeout: 30000 }
    ),
    runOnWeb(targets, '/opt/ords/bin/ords --version 2>/dev/null || echo unknown', {
      timeout: 30000,
    }),
    runOnWeb(
      targets,
      '/opt/tomcat/bin/version.sh 2>/dev/null | grep "Server version" | awk \'{print $3}\' || echo unknown',
      { timeout: 30000 }
    ),
    runOnDb(
      targets,
      `rpm -q 'oracle-database-*' 'oracle-ai-database-*' 2>/dev/null || echo unknown`,
      { timeout: 30000 }
    ),
  ]);

  const extract = (
    res: PromiseSettledResult<{ stdout: string; stderr: string }>,
    pattern?: RegExp
  ): string | null => {
    if (res.status !== 'fulfilled') return null;
    return extractVersion(res.value.stdout, pattern);
  };

  return {
    apex: extract(apexRes, /(\d+\.\d+\.\d+\.\d+\.\d+)/),
    ords: extract(ordsRes, /(\d+\.\d+\.\d+\.\d+\.\d+)/) || extract(ordsRes, /(\d+\.\d+\.\d+)/),
    tomcat: extract(tomcatRes, /(\d+\.\d+\.\d+)/),
    // Marketing version from the RPM name, e.g. oracle-database-free-23ai-1.0-1,
    // oracle-ai-database-free-26ai-23.26.0-1, oracle-database-xe-21c-1.0-1
    oracle: extract(oracleRes, /oracle-(?:ai-)?database-(?:free|xe)-([0-9]+[a-z]+)/i),
  };
}

/**
 * Update a single APEX component to a target version.
 * Optionally creates a VM snapshot before the update.
 */
export async function updateComponent(
  serviceId: string,
  component: ApexComponent,
  targetVersion: string,
  options?: { preBackup?: boolean }
): Promise<void> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');

  const targets = await resolveApexTargets(service);

  if (options?.preBackup) {
    const { BackupService } = await import('../backup.js');
    const backup = new BackupService();
    const { JobLogger } = await import('../../jobs/log.js');
    const logger = new JobLogger(`apex-update-${serviceId}-${Date.now()}`);
    await backup.backupVmSnapshots(logger, { vmIds: [service.vmId!] });
  }

  switch (component) {
    case 'ords': {
      await uploadRuntimeScript(targets, 'install-ords.sh', '/tmp/install-ords.sh', 'web');
      await runOnWeb(targets, `sudo /tmp/install-ords.sh --version ${targetVersion}`, {
        timeout: 600000,
      });
      await runOnWeb(targets, 'sudo systemctl restart tomcat', { timeout: 60000 });
      break;
    }
    case 'tomcat': {
      await uploadRuntimeScript(targets, 'install-tomcat.sh', '/tmp/install-tomcat.sh', 'web');
      await runOnWeb(targets, `sudo /tmp/install-tomcat.sh --version ${targetVersion}`, {
        timeout: 600000,
      });
      await runOnWeb(targets, 'sudo systemctl restart tomcat', { timeout: 60000 });
      break;
    }
    case 'apex': {
      await uploadRuntimeScript(targets, 'install-apex.sh', '/tmp/install-apex.sh', 'db');
      await runOnDb(targets, `sudo /tmp/install-apex.sh --version ${targetVersion} --upgrade`, {
        timeout: 1200000,
      });
      await runOnWeb(targets, 'sudo systemctl restart tomcat', { timeout: 60000 });
      break;
    }
    case 'oracle': {
      // Only minor version updates are supported via dnf. Package and
      // service names differ per edition: 23ai/26ai only exist as Free,
      // 19c/21c only as XE.
      const oracleVersion = String(
        ((service.config as Record<string, unknown>) ?? {}).oracle_version || '26ai'
      );
      const pkgMap: Record<string, { pkg: string; service: string }> = {
        '26ai': { pkg: 'oracle-ai-database-free-26ai*', service: 'oracle-free-26ai' },
        '23ai': { pkg: 'oracle-database-free-23ai*', service: 'oracle-database-free-23ai' },
        '21c': { pkg: 'oracle-database-xe-21c*', service: 'oracle-xe-21c' },
        '19c': { pkg: 'oracle-database-xe-19c*', service: 'oracle-xe-19c' },
      };
      const target = pkgMap[oracleVersion] ?? pkgMap['26ai'];
      await runOnDb(targets, `sudo dnf update -y '${target.pkg}'`, { timeout: 1800000 });
      await runOnDb(targets, `sudo systemctl restart ${target.service} || true`, {
        timeout: 300000,
      });
      break;
    }
    default:
      throw new Error(`Unsupported component: ${component}`);
  }
}

/**
 * List APEX workspaces.
 */
export async function listWorkspaces(
  serviceId: string
): Promise<Array<{ name: string; id: number }>> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');

  const targets = await resolveApexTargets(service);
  const pdb = getApexPdbName(service);
  const { stdout } = await runOnDb(
    targets,
    `sudo -u oracle bash -c "source /etc/profile.d/oracle.sh && echo \\"alter session set container = ${pdb}; select workspace, workspace_id from apex_workspaces order by workspace;\\" | sqlplus -s / as sysdba"`,
    { timeout: 30000 }
  );

  const lines = stdout.split('\n').filter((l) => l.trim() && !l.startsWith('---'));
  return lines.map((line) => {
    const [name, id] = line.trim().split(/\s+/);
    return { name, id: parseInt(id, 10) };
  });
}

/**
 * Create a new APEX workspace with an optional developer user.
 */
export async function createWorkspace(
  serviceId: string,
  workspaceName: string,
  options?: { devUsername?: string; devPassword?: string; devEmail?: string }
): Promise<void> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');

  const targets = await resolveApexTargets(service);
  await uploadRuntimeScript(targets, 'manage-workspace.sh', '/tmp/manage-workspace.sh');

  const args = [
    'create',
    workspaceName,
    options?.devUsername || '',
    options?.devPassword || '',
    options?.devEmail || '',
  ];

  await runOnDb(
    targets,
    `sudo ORACLE_PDB=${getApexPdbName(service)} /tmp/manage-workspace.sh ${args.join(' ')}`,
    { timeout: 300000 }
  );
}

/**
 * Delete an APEX workspace.
 */
export async function deleteWorkspace(serviceId: string, workspaceName: string): Promise<void> {
  const service = await serviceRepository.findUnique({ where: { id: serviceId } });
  if (!service) throw new Error('Service not found');

  const targets = await resolveApexTargets(service);
  await uploadRuntimeScript(targets, 'manage-workspace.sh', '/tmp/manage-workspace.sh');

  await runOnDb(
    targets,
    `sudo ORACLE_PDB=${getApexPdbName(service)} /tmp/manage-workspace.sh delete ${workspaceName}`,
    { timeout: 300000 }
  );
}
