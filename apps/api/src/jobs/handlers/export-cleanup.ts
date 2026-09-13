import { Job } from 'bullmq';
import { readdir, stat, rm } from 'fs/promises';
import path from 'path';
import { logger } from '../../lib/logger.js';

/**
 * Delete org data export archives older than EXPORT_RETENTION_DAYS.
 * Walks /data/exports/<orgId>/*.json.enc and removes stale files.
 * Job records are left in place for audit; only the archive bytes are purged.
 */
export async function handleExportCleanup(_job: Job): Promise<void> {
  const exportsDir = process.env.DATA_EXPORTS_DIR || '/data/exports';
  const retentionDays = Number(process.env.EXPORT_RETENTION_DAYS) || 7;
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let scanned = 0;
  let deleted = 0;
  let failed = 0;

  try {
    const orgEntries = await readdir(exportsDir, { withFileTypes: true });
    for (const orgEntry of orgEntries) {
      if (!orgEntry.isDirectory()) continue;
      const orgDir = path.join(exportsDir, orgEntry.name);
      const files = await readdir(orgDir, { withFileTypes: true });
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.json.enc')) continue;
        scanned++;
        const filePath = path.join(orgDir, file.name);
        try {
          const info = await stat(filePath);
          if (info.mtimeMs < cutoff) {
            await rm(filePath);
            deleted++;
          }
        } catch (err) {
          failed++;
          logger.warn(`Failed to clean up export file ${filePath}:`, err);
        }
      }
    }
    logger.info(
      `Export cleanup complete: ${deleted} deleted, ${failed} failed, ${scanned} scanned`
    );
  } catch (err) {
    logger.warn('Export cleanup directory scan failed:', err);
  }
}
