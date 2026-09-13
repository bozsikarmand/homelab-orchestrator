import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import * as path from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// The spec is generated next to the sources; the Docker build copies it into
// dist, but plain `tsc` output (e2e job, ad-hoc runs) has no copy step. A
// missing spec must not crash the whole API at import time — degrade to an
// empty spec and keep serving.
function loadSpec(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(path.join(__dirname, '../openapi.json'), 'utf8'));
  } catch {
    return {
      openapi: '3.0.0',
      info: { title: 'Homelab Orchestrator API (spec unavailable)', version: '0.0.0' },
      paths: {},
    };
  }
}

const spec = loadSpec();

export const docsRouter: Router = Router();

// Serve raw OpenAPI spec
docsRouter.get('/openapi.json', (_req, res) => {
  res.json(spec);
});

// Serve Swagger UI
const swaggerHtml = swaggerUi.generateHTML(spec, {
  customSiteTitle: 'Homelab Orchestrator API Docs',
});

docsRouter.use('/docs', swaggerUi.serveFiles(spec));
docsRouter.get('/docs', (_req, res) => {
  res.send(swaggerHtml);
});
