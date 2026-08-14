import { serviceRepository } from '../../repositories/service.js';
import { serviceLogRepository } from '../../repositories/serviceLog.js';
import { logger } from '../../lib/logger.js';
/**
 * APEX log aggregation service.
 *
 * Collects logs from APEX VMs (Tomcat, ORDS, Oracle alert log) and stores
 * them in the ServiceLog table for centralized viewing.
 */

import { resolveApexTargets, runOnDb, runOnWeb } from './common.js';

const MAX_LOGS_PER_RUN = 500;

/**
 * Collect logs from all running APEX services.
 */
export async function collectApexLogs(): Promise<{ collected: number }> {
  const services = await serviceRepository.findMany({
    where: { catalogSlug: 'apex', status: 'RUNNING' },
  });

  let totalCollected = 0;

  for (const service of services) {
    try {
      const targets = await resolveApexTargets(service);

      // Get last collected timestamp per source
      const lastLogs = await serviceLogRepository.groupBy({
        by: ['source'],
        where: { serviceId: service.id },
        _max: { loggedAt: true },
      });

      const lastBySource = new Map<string, Date>();
      for (const row of lastLogs) {
        if (row._max.loggedAt) lastBySource.set(row.source, row._max.loggedAt);
      }

      // Collect Tomcat logs
      const tomcatSince =
        lastBySource.get('tomcat')?.toISOString() ||
        new Date(Date.now() - 6 * 60 * 1000).toISOString();
      const tomcatLogs = await runOnWeb(
        targets,
        `journalctl -u tomcat --since "${tomcatSince}" -o json --no-pager 2>/dev/null | tail -${MAX_LOGS_PER_RUN}`,
        { timeout: 30000 }
      );

      // Collect ORDS logs
      const ordsSince =
        lastBySource.get('ords')?.toISOString() ||
        new Date(Date.now() - 6 * 60 * 1000).toISOString();
      const ordsLogs = await runOnWeb(
        targets,
        `journalctl -u ords --since "${ordsSince}" -o json --no-pager 2>/dev/null | tail -${MAX_LOGS_PER_RUN}`,
        { timeout: 30000 }
      );

      // Collect Oracle alert log errors
      const alertSince =
        lastBySource.get('oracle-alert')?.toISOString() ||
        new Date(Date.now() - 6 * 60 * 1000).toISOString();
      const alertLogs = await runOnDb(
        targets,
        `sudo -u oracle bash -c "source /etc/profile.d/oracle.sh 2>/dev/null || true; find \\\$ORACLE_BASE/diag/rdbms/*/trace/alert_*.log -newermt '${alertSince}' -exec grep -E 'ORA-' {} + 2>/dev/null | tail -${MAX_LOGS_PER_RUN}"`,
        { timeout: 30000 }
      );

      // Insert logs
      const entries: Array<{
        serviceId: string;
        source: string;
        level: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
        message: string;
        loggedAt: Date;
      }> = [];

      for (const line of tomcatLogs.stdout.split('\n')) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          entries.push({
            serviceId: service.id,
            source: 'tomcat',
            level: obj.PRIORITY <= 3 ? 'ERROR' : obj.PRIORITY <= 4 ? 'WARN' : 'INFO',
            message: obj.MESSAGE || line,
            loggedAt: new Date(
              obj.__REALTIME_TIMESTAMP ? parseInt(obj.__REALTIME_TIMESTAMP, 10) / 1000 : Date.now()
            ),
          });
        } catch {
          entries.push({
            serviceId: service.id,
            source: 'tomcat',
            level: 'INFO',
            message: line,
            loggedAt: new Date(),
          });
        }
      }

      for (const line of ordsLogs.stdout.split('\n')) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          entries.push({
            serviceId: service.id,
            source: 'ords',
            level: obj.PRIORITY <= 3 ? 'ERROR' : obj.PRIORITY <= 4 ? 'WARN' : 'INFO',
            message: obj.MESSAGE || line,
            loggedAt: new Date(
              obj.__REALTIME_TIMESTAMP ? parseInt(obj.__REALTIME_TIMESTAMP, 10) / 1000 : Date.now()
            ),
          });
        } catch {
          entries.push({
            serviceId: service.id,
            source: 'ords',
            level: 'INFO',
            message: line,
            loggedAt: new Date(),
          });
        }
      }

      for (const line of alertLogs.stdout.split('\n')) {
        if (!line.trim()) continue;
        entries.push({
          serviceId: service.id,
          source: 'oracle-alert',
          level: 'ERROR',
          message: line,
          loggedAt: new Date(),
        });
      }

      if (entries.length > 0) {
        await serviceLogRepository.createMany({ data: entries });
        totalCollected += entries.length;
      }
    } catch (err: any) {
      logger.error(`Failed to collect logs for APEX service ${service.id}:`, err.message);
    }
  }

  return { collected: totalCollected };
}
