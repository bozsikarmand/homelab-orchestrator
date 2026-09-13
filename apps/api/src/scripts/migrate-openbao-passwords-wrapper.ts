/**
 * One-time migration for OpenBao KV service secrets.
 *
 * Older deployments stored generated passwords under a `_passwords` wrapper
 * key inside the single KV v2 document at `secret/data/services/<slug>/<id>`.
 * Current OpenBao Agent templates expect a flat document where each password
 * is a top-level key (`.Data.data.<field>`).
 *
 * This script iterates over all service instances, reads their KV document,
 * and if a `_passwords` wrapper is found, rewrites the document with the
 * wrapper contents promoted to top-level keys. The `_passwords` key itself
 * is removed. Existing top-level keys outside `_passwords` are preserved.
 *
 * Run after building the API:
 *   node apps/api/dist/scripts/migrate-openbao-passwords-wrapper.js
 *
 * Requirements:
 *   - DATABASE_URL pointing at the orchestrator database.
 *   - OpenBao reachable (via OPENBAO_URL/OPENBAO_TOKEN or auto-discovered
 *     from a running `openbao` service record).
 *   - The script is a no-op for services whose secrets are already flat.
 */

import { prisma } from '../lib/prisma.js';
import { getSecretsManager } from '../services/secrets-manager.js';

async function main() {
  const secretsMgr = await getSecretsManager();
  if (!secretsMgr) {
    throw new Error(
      'No secrets manager configured; set SECRETS_BACKEND=openbao and required env vars'
    );
  }
  if (secretsMgr.backend !== 'openbao') {
    // eslint-disable-next-line no-console
    console.log(
      `Secrets backend is ${secretsMgr.backend}; this migration only applies to openbao.`
    );
    await prisma.$disconnect();
    return;
  }

  const services = await prisma.service.findMany({
    select: { id: true, catalogSlug: true, name: true },
  });

  let migrated = 0;
  let alreadyFlat = 0;
  let skipped = 0;

  for (const service of services) {
    try {
      const secrets = await secretsMgr.readServiceSecrets(service.catalogSlug, service.id);
      if (!secrets) {
        skipped++;
        continue;
      }

      const wrapped = secrets._passwords;
      if (!wrapped || typeof wrapped !== 'object' || Object.keys(wrapped).length === 0) {
        alreadyFlat++;
        continue;
      }

      const flattened: Record<string, string> = {};
      for (const [key, value] of Object.entries(secrets)) {
        if (key === '_passwords') continue;
        if (typeof value === 'string') {
          flattened[key] = value;
        }
      }
      for (const [key, value] of Object.entries(wrapped as Record<string, unknown>)) {
        if (typeof value === 'string') {
          flattened[key] = value;
        }
      }

      await secretsMgr.writeServiceSecrets(service.catalogSlug, service.id, flattened);
      migrated++;
      // eslint-disable-next-line no-console
      console.log(`Migrated ${service.catalogSlug}/${service.id} (${service.name})`);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        `Failed to migrate ${service.catalogSlug}/${service.id}:`,
        err instanceof Error ? err.message : err
      );
      skipped++;
    }
  }

  // eslint-disable-next-line no-console
  console.log(
    `Migration complete: ${migrated} migrated, ${alreadyFlat} already flat, ${skipped} skipped.`
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error('Migration failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
