import { Job } from 'bullmq';
import { logger } from '../../lib/logger.js';
import { GeoipService } from '../../services/geoip.js';

/**
 * Weekly system job: refresh MaxMind GeoLite2-City data in the APEX DB.
 *
 * No DB Job/JobLog records — this runs as a system job (alongside
 * health-check / backup-cleanup). Progress lines go to container stdout
 * which Podman captures into the orchestrator service log.
 */
export async function handleRefreshGeoIP(_job: Job): Promise<void> {
  const tag = '[refresh-geoip]';
  const log = logger.child({ tag });
  const startedAt = Date.now();
  try {
    await new GeoipService().refresh(log);
    const secs = Math.round((Date.now() - startedAt) / 1000);
    log.info(`done in ${secs}s`);
  } catch (err) {
    log.error({ err }, 'failed');
    throw err;
  }
}
