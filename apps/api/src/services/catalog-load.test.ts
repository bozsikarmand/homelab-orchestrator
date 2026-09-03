import { logger } from '../lib/logger.js';
import { describe, it, expect } from 'vitest';
import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { parse as parseYaml } from 'yaml';
import { validateCatalog, validateServiceDefinitionSafe } from './catalog-schema.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVICES_DIR = process.env.SERVICES_DIR || join(__dirname, '../../../../packages/services');

describe('repo service catalog', () => {
  it(
    'catalog.yaml validates and every registered service.yaml is schema-valid',
    async () => {
      const catalogRaw = parseYaml(await readFile(join(SERVICES_DIR, 'catalog.yaml'), 'utf-8'));
      const catalog = validateCatalog(catalogRaw);
      expect(catalog.services.length).toBeGreaterThan(0);

      for (const entry of catalog.services) {
        const serviceRaw = parseYaml(
          await readFile(join(SERVICES_DIR, entry.path, 'service.yaml'), 'utf-8')
        );
        const result = validateServiceDefinitionSafe(serviceRaw);
        if (!result.success) {
          logger.error(`${entry.slug}:`, result.errors);
        }
        expect(result.success, `service "${entry.slug}" failed schema validation`).toBe(true);
      }
    },
    30000
  );
});
